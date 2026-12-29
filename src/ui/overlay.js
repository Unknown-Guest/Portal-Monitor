window.float.on(({ values: v, show, fahrenheit }) => {
  const rows = [];
  if (show.fps) rows.push(['FPS', v?.fps ? Math.round(v.fps) : '\u2014']);
  if (show.cpu) rows.push(['CPU', `${percent(v?.cpu)}${v?.cpuTemp ? `  ${degrees(v.cpuTemp, fahrenheit)}` : ''}`]);
  if (show.gpu) rows.push(['GPU', `${percent(v?.gpu)}${v?.gpuTemp ? `  ${degrees(v.gpuTemp, fahrenheit)}` : ''}`]);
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
