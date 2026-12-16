import { TRANSLATION_LANGUAGES, type TranslationSettingsInput } from '@folio/dto';
import { ArrowLeftRight } from 'lucide-react';
import { useId } from 'react';
import { Button, Option, Select } from './controls.js';

export type LanguagePair = Pick<TranslationSettingsInput, 'sourceLanguage' | 'targetLanguage'>;

export function LanguageFields({
  pair, onChange, disabled,
}: {
  pair: LanguagePair;
  onChange: (next: LanguagePair) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const { sourceLanguage, targetLanguage } = pair;
  const options = TRANSLATION_LANGUAGES.map(({ value, label }) => (
    <Option key={value} value={value}>{label}</Option>
  ));
  const swap = () => onChange({ sourceLanguage: targetLanguage, targetLanguage: sourceLanguage });

  return (
    <div className="translation-languages">
      <div className="field">
        <label className="field-label" htmlFor={id + '-source'}>原文语言</label>
        <Select
          id={id + '-source'}
          value={sourceLanguage}
          disabled={disabled}
          onValueChange={(value) => value === targetLanguage ? swap() : onChange({ sourceLanguage: value, targetLanguage })}
        >
          {options}
        </Select>
      </div>
      <Button className="btn btn-ghost" aria-label="交换语言" title="交换语言" disabled={disabled} onClick={swap}>
        <ArrowLeftRight size={16} />
      </Button>
      <div className="field">
        <label className="field-label" htmlFor={id + '-target'}>译文语言</label>
        <Select
          id={id + '-target'}
          value={targetLanguage}
          disabled={disabled}
          onValueChange={(value) => value === sourceLanguage ? swap() : onChange({ sourceLanguage, targetLanguage: value })}
        >
          {options}
        </Select>
      </div>
    </div>
  );
}
