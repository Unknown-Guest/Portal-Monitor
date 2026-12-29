const box = document.getElementById('box');
box.onclick = () => window.float.open();
window.float.on(({ warnings, fahrenheit }) => {
  const title = document.createElement('h1');
  title.textContent = 'Warning';
  box.replaceChildren(title, ...warnings.map((w) => {
    const row = document.createElement('p'), name = document.createElement('span'), value = document.createElement('span');
    name.textContent = w.label;
    value.textContent = w.unit === 'temp' ? degrees(w.value, fahrenheit) : percent(w.value);
    row.append(name, value);
    return row;
  }));
});
