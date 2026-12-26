import { expect, it } from 'vitest';
import { downloadRange } from './download-range.js';

it('selects inclusive ranges against the current strong validator only', () => {
  const select = (range?: string, tag?: string) => downloadRange(100, '"new"', range, tag);
  for (const range of [undefined, 'items=1-4', 'bytes=-', 'bytes=0-1,3-6', 'bytes=abc-']) {
    expect(select(range)).toEqual({ status: 200 });
  }
  for (const validator of ['"old"', 'W/"new"', 'Wed, 21 Oct 2015 07:28:00 GMT']) {
    expect(select('bytes=34-', validator)).toEqual({ status: 200 });
  }
  expect(select('bytes=7-', '"new"')).toEqual({ status: 206, start: 7, end: 99 });
  expect(select('bytes=0-0')).toEqual({ status: 206, start: 0, end: 0 });
  expect(select('bytes=-3')).toEqual({ status: 206, start: 97, end: 99 });
  expect(select('bytes=-200')).toEqual({ status: 206, start: 0, end: 99 });
  expect(select('bytes=9-9999999999999999999999')).toEqual({ status: 206, start: 9, end: 99 });
  for (const range of ['bytes=-0', 'bytes=100-', 'bytes=4-1', 'bytes=99999999999999999999-']) {
    expect(select(range)).toEqual({ status: 416 });
  }
});
