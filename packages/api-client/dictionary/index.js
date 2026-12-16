const shards = {
  a: () => import('./dist/a.js'),
  b: () => import('./dist/b.js'),
  c: () => import('./dist/c.js'),
  d: () => import('./dist/d.js'),
  e: () => import('./dist/e.js'),
  f: () => import('./dist/f.js'),
  g: () => import('./dist/g.js'),
  h: () => import('./dist/h.js'),
  i: () => import('./dist/i.js'),
  j: () => import('./dist/j.js'),
  k: () => import('./dist/k.js'),
  l: () => import('./dist/l.js'),
  m: () => import('./dist/m.js'),
  n: () => import('./dist/n.js'),
  o: () => import('./dist/o.js'),
  p: () => import('./dist/p.js'),
  q: () => import('./dist/q.js'),
  r: () => import('./dist/r.js'),
  s: () => import('./dist/s.js'),
  t: () => import('./dist/t.js'),
  u: () => import('./dist/u.js'),
  v: () => import('./dist/v.js'),
  w: () => import('./dist/w.js'),
  x: () => import('./dist/x.js'),
  y: () => import('./dist/y.js'),
  z: () => import('./dist/z.js'),
};

export async function loadLetter(letter) {
  return (await shards[letter]()).default;
}
export { default as dictionaryLicense } from './dist/license.js';
