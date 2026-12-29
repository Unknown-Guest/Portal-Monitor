window.float.on(({ values: v, show, fahrenheit }) => {
  const rows = [];
  // A chip's line: usage, temperature, then whichever extras are switched on and readable.
  const chip = (used, temperature, clock, power) => [percent(used), temperature ? degrees(temperature, fahrenheit) : '',
    show.clocks && clock ? clock : '', show.power && power ? watts(power) : ''].filter(Boolean).join('  ');
  if (show.fps) rows.push(['FPS', v?.fps ? Math.round(v.fps) : '\u2014']);
  if (show.low) rows.push(['1% LOW', v?.low ? Math.round(v.low) : '\u2014']);
  if (show.cpu) rows.push(['CPU', chip(v?.cpu, v?.cpuTemp, v?.cpuMhz ? ghz(v.cpuMhz) : '', v?.cpuPower)]);
  if (show.gpu) rows.push(['GPU', chip(v?.gpu, v?.gpuTemp, v?.gpuClock ? megahertz(v.gpuClock) : '', v?.gpuPower)]);
  if (show.vram) rows.push(['VRAM', bytes(v?.vram)]);
  if (show.ram) rows.push(['RAM', percent(v?.ram)]);
  if (show.storage) rows.push(['DISK', show.storageShows === 'usage' ? percent(v?.disk) : degrees(v?.driveTemp, fahrenheit)]);
  const box = document.getElementById('box');
  box.style.opacity = show.opacity / 100;
  box.replaceChildren(...rows.flatMap(([name, value]) => {
    const a = document.createElement('span'), b = document.createElement('b');
    a.textContent = name;
    b.textContent = value;
    return [a, b];
  }));
});
