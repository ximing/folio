import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button, Disclosure, Input, NumberField, Option, Select, Slider } from '../../components/controls.js';

describe('Folio form controls', () => {
  it('preserves numeric and empty filter values and displays only the selected label', () => {
    const view = (value: number | '') => renderToStaticMarkup(h(Select, {
      'aria-label': '巡航层级', value, onValueChange() {},
      children: [
        h(Option, { key: 'all', value: '', children: '全部' }),
        [1, 2, 3].map(tier => h(Option, { key: tier, value: tier, children: ['层级 ', tier] })),
      ],
    }));
    expect(view('')).toContain('全部');
    const tier = view(2);
    expect(tier).toContain('层级 2');
    expect(tier).not.toContain('全部');
    expect(tier).toContain('role="combobox"');
    expect(tier).toContain('aria-expanded="false"');
    expect(tier).toContain('aria-label="巡航层级"');
  });

  it('only submits through the explicit submit action and keeps passwords masked', () => {
    const form = renderToStaticMarkup(h('form', {},
      h(Input, { type: 'password', autoComplete: 'current-password' }),
      h(Disclosure, {
        summary: '选项', children: h(NumberField, { min: 1, max: 100, id: 'count' }),
      }),
      h(Button, { type: 'submit' }, '提交'),
    ));
    expect(form).toContain('type="password"');
    expect(form).toContain('autoComplete="current-password"');
    expect(form.match(/type="submit"/g)).toHaveLength(1);
    expect(form.match(/type="button"/g)).toHaveLength(4);
  });

  it('computes the visible fill from the actual range including fractional reader settings', () => {
    const view = (value: number) => renderToStaticMarkup(h(Slider, {
      min: 1.5, max: 2.5, step: 0.1, value, 'aria-label': '行距', onChange() {},
    }));
    expect(view(2)).toContain('--fill:50%');
    expect(view(0)).toContain('--fill:0%');
    expect(view(3)).toContain('--fill:100%');
  });
});
