import { useEffect, useState } from 'react';
import { ReaderSettingsSheet } from '../reader/ReaderSettingsSheet.js';
import { toast } from '../../components/toast.js';
import {
  DEFAULT_READER_PREFS,
  loadReaderPrefs,
  mergeReaderPrefs,
  saveReaderPrefs,
  type ReaderPrefs,
} from '../../lib/reader-prefs.js';

export function ReaderPrefsSheet({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const [prefs, setPrefs] = useState<ReaderPrefs>(DEFAULT_READER_PREFS);

  useEffect(() => {
    if (visible) {
      void loadReaderPrefs().then(setPrefs);
    }
  }, [visible]);

  const update = (patch: Partial<ReaderPrefs>) => {
    const next = mergeReaderPrefs(prefs, patch);
    setPrefs(next);
    void saveReaderPrefs(next);
  };

  return (
    <ReaderSettingsSheet
      visible={visible}
      title="默认阅读排版"
      prefs={prefs}
      onUpdatePrefs={update}
      onResetPrefs={() => {
        update(DEFAULT_READER_PREFS);
        toast('已恢复默认排版');
      }}
      onClose={onClose}
    />
  );
}
