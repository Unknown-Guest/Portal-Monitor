const degrees = (c, fahrenheit) => (c === null || c === undefined ? '\u2014' : `${Math.round(fahrenheit ? c * 1.8 + 32 : c)}\u00b0${fahrenheit ? 'F' : 'C'}`);
const percent = (n) => (n === null || n === undefined ? '\u2014' : `${Math.round(n)}%`);
const bytes = (n) => {
  if (n === null || n === undefined) return '\u2014';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(n >= 100 * 1024 ** 2 ? 0 : 1)} MB`;
  return `${Math.round(n / 1024)} KB`;
};
const ghz = (mhz) => (mhz === null || mhz === undefined ? '\u2014' : `${(mhz / 1000).toFixed(2)} GHz`);
const megahertz = (mhz) => (mhz === null || mhz === undefined ? '\u2014' : `${Math.round(mhz)} MHz`);
const watts = (n) => (n === null || n === undefined ? '\u2014' : `${Math.round(n)} W`);
const speed = (n) => (n === null || n === undefined ? '\u2014' : `${bytes(n)}/s`);
