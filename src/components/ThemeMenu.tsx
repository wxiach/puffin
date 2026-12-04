import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from '@/components/ui/menu';
import type { ThemeMode } from '@/lib/types';

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemeMode;
  label: string;
  Icon: typeof Sun;
}> = [
  { value: 'auto', label: '跟随系统', Icon: Monitor },
  { value: 'light', label: '浅色', Icon: Sun },
  { value: 'dark', label: '深色', Icon: Moon },
];

export function ThemeMenu({
  value,
  onChange,
}: {
  value: ThemeMode;
  onChange: (theme: ThemeMode) => void;
}) {
  const current = THEME_OPTIONS.find((opt) => opt.value === value) || THEME_OPTIONS[0];
  const CurrentIcon = current.Icon;

  return (
    <Menu>
      <MenuTrigger
        aria-label={`外观：${current.label}`}
        title={`外观：${current.label}`}
        className="inline-flex items-center justify-center w-9 h-9 rounded-none bg-transparent text-ink3 hover:bg-hover hover:text-ink cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-accent-line"
      >
        <CurrentIcon className="w-[17px] h-[17px]" />
      </MenuTrigger>
      <MenuPopup align="end" className="min-w-[136px]">
        {THEME_OPTIONS.map(({ value: optValue, label, Icon }) => {
          const active = value === optValue;
          return (
            <MenuItem
              key={optValue}
              onClick={() => onChange(optValue)}
              className={active ? 'text-ink font-medium' : undefined}
            >
              <Icon className="w-3.5 h-3.5 shrink-0 text-ink3" />
              <span className="flex-1">{label}</span>
              {active && <Check className="w-3.5 h-3.5 shrink-0 text-ink" />}
            </MenuItem>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}
