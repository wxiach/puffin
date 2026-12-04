import { useCallback, useEffect, useState } from 'react';
import { ManagePanel, type ManageTab } from '@/components/ManagePanel';
import {
  applyTheme,
  DEFAULTS,
  loadPrefs,
  savePrefs,
  systemDarkMq,
} from '@/lib/storage';
import type { Prefs } from '@/lib/types';

function initialTabFromHash(): ManageTab {
  const hash = window.location.hash.replace(/^#/, '').toLowerCase();
  if (hash === 'settings' || hash === 'snapshots' || hash === 'organize') return hash;
  return 'settings';
}

export function OptionsApp() {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULTS);

  useEffect(() => {
    loadPrefs().then((loaded) => {
      setPrefs(loaded);
      applyTheme(loaded.theme);
    });
  }, []);

  useEffect(() => {
    const onMq = () => applyTheme(prefs.theme);
    systemDarkMq?.addEventListener('change', onMq);
    return () => systemDarkMq?.removeEventListener('change', onMq);
  }, [prefs.theme]);

  const handlePatch = useCallback((patch: Partial<Prefs>) => {
    if (patch.theme !== undefined) applyTheme(patch.theme);
    setPrefs((prev) => ({ ...prev, ...patch }));
    savePrefs(patch);
  }, []);

  return (
    <ManagePanel
      prefs={prefs}
      onPatchPrefs={handlePatch}
      initialTab={initialTabFromHash()}
      className="w-[740px] max-w-full h-[540px]"
    />
  );
}
