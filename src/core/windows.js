// Picks out of Windows' System event log (exported as XML) what the crash history needs.
const DAYS = 30;

function events(xml, now = Date.now()) {
  const found = { total: 0, newest: 0, crashes: [], power: [], whea: [], disk: 0, memory: [] };
  for (const block of String(xml).split('</Event>')) {
    const provider = block.match(/<Provider Name="([^"]*)"/)?.[1];
    if (!provider) continue;
    found.total++;
    const id = Number(block.match(/<EventID[^>]*>(\d+)</)?.[1]);
    const time = Date.parse(block.match(/<TimeCreated SystemTime="([^"]*)"/)?.[1] || '');
    if (!Number.isFinite(time)) continue;
    found.newest = Math.max(found.newest, time);
    if (now - time > DAYS * 86400000) continue;
    const data = (name) => block.match(new RegExp(`<Data Name="${name}">([^<]*)</Data>`))?.[1];
    if (provider === 'Microsoft-Windows-WER-SystemErrorReporting' && id === 1001) found.crashes.push({ time, text: data('param1') || '' });
    else if (provider === 'Microsoft-Windows-Kernel-Power' && id === 41) found.power.push({ time, code: Number(data('BugcheckCode')) || 0 });
    else if (provider === 'Microsoft-Windows-WHEA-Logger') found.whea.push({ time, id, level: Number(block.match(/<Level>(\d+)</)?.[1] || 0), component: '' });
    else if (provider === 'disk' && [7, 51, 153].includes(id)) found.disk++;
    else if (provider === 'Microsoft-Windows-MemoryDiagnostics-Results') found.memory.push({ time, id });
  }
  return found;
}
module.exports = { events };
