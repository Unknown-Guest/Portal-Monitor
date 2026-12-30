// Graphics test: writes a pattern into video memory, then has the card check it while doing heavy sums.
// Each submission is small, so Windows never sees the card as hung unless it really is.
const WORDS = 1 << 24;               // 64 MB in each buffer
const SHADER = `
struct Job { seed: u32, spin: u32 }
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@group(0) @binding(1) var<storage, read_write> bad: atomic<u32>;
@group(0) @binding(2) var<uniform> job: Job;
fn mix(x: u32) -> u32 { var v = x ^ (x >> 16u); v = v * 0x7feb352du; v = v ^ (v >> 15u); v = v * 0x846ca68bu; return v ^ (v >> 16u); }
// The same sums done twice over must agree with what was stored.
fn value(i: u32) -> u32 { var v = i ^ job.seed; for (var k = 0u; k < job.spin; k = k + 1u) { v = mix(v + k); } return v; }
@compute @workgroup_size(256) fn write(@builtin(global_invocation_id) id: vec3<u32>) { let i = id.y * 262144u + id.x; data[i] = value(i); }
@compute @workgroup_size(256) fn check(@builtin(global_invocation_id) id: vec3<u32>) { let i = id.y * 262144u + id.x; if (data[i] != value(i)) { atomicAdd(&bad, 1u); } }
`;

async function test({ kind, seconds, memory }) {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) return { none: 'No graphics card could be tested' };
  const device = await adapter.requestDevice();
  let lost = false;
  device.lost.then((why) => { if (why.reason !== 'destroyed') lost = true; });
  const module = device.createShaderModule({ code: SHADER });
  const layout = device.createBindGroupLayout({ entries: [0, 1, 2].map((binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: binding === 2 ? 'uniform' : 'storage' } })) });
  const pipeline = (entryPoint) => device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint } });
  const passes = { write: pipeline('write'), check: pipeline('check') };
  const make = (size, usage) => device.createBuffer({ size, usage });
  const blocks = [];
  while (blocks.length * WORDS * 4 < memory) {
    device.pushErrorScope('out-of-memory');
    const buffer = make(WORDS * 4, GPUBufferUsage.STORAGE);
    if (await device.popErrorScope()) break;
    blocks.push(buffer);
  }
  if (!blocks.length) return { none: 'Not enough free video memory' };
  const bad = make(4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
  const back = make(4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
  const job = make(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const groups = blocks.map((b) => device.createBindGroup({ layout, entries: [b, bad, job].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
  const submit = async (entry, group, copy) => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(passes[entry]);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(1024, WORDS / 262144);
    pass.end();
    if (copy) encoder.copyBufferToBuffer(bad, 0, back, 0, 4);
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
  };
  // Memory testing moves data; load testing spends its time on sums. The amount of sums starts small
  // and is matched to the card, so a slow one is never mistaken for a hung one.
  let spin = kind === 'memory' ? 1 : 4;
  const started = performance.now();
  let errors = 0, round = 0, said = 0;
  while ((performance.now() - started) / 1000 < seconds && !lost) {
    device.queue.writeBuffer(job, 0, new Uint32Array([(Math.imul(++round, 0x9e3779b1)) >>> 0, spin]));
    let slowest = 0;
    for (const group of groups) {
      const from = performance.now();
      await submit('write', group);
      slowest = Math.max(slowest, performance.now() - from);
    }
    for (let i = 0; i < groups.length && (performance.now() - started) / 1000 < seconds + 30; i++) {
      await submit('check', groups[i], true);
      await back.mapAsync(GPUMapMode.READ);
      errors = Math.max(errors, new Uint32Array(back.getMappedRange())[0]);
      back.unmap();
      const gone = (performance.now() - started) / 1000;
      if (gone - said >= 1) { said = gone; window.bench.say({ progress: Math.min(100, (gone / seconds) * 100), left: Math.max(0, seconds - gone) }); }
    }
    // Aim for about a twentieth of a second a piece.
    if (kind !== 'memory') spin = Math.max(1, Math.min(512, Math.round(spin * Math.min(2, 50 / Math.max(1, slowest)))));
  }
  if (lost) return { lost: true };
  device.destroy();
  return { errors, bytes: blocks.length * WORDS * 4 };
}

window.bench.start((job) => test(job).then(
  (r) => window.bench.say({ done: r }),
  (e) => window.bench.say({ done: /lost|destroyed|removed/i.test(e.message) ? { lost: true } : { none: 'The graphics test could not run' } }),
));
