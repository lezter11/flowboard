import { useEffect, useMemo, useState } from 'react';
import { SelectMenu } from '../ui/select-menu';
import { validTimezone } from '@/lib/preferences-state';

const FALLBACK_ZONES = [
  'Asia/Kolkata',
  'America/New_York',
  'Europe/London',
  'America/Los_Angeles',
  'Pacific/Kiritimati',
];

function zoneCity(value: string, duplicateCities: Set<string>): string {
  if (value === 'UTC') return 'UTC';
  const parts = value.split('/').map((part) => part.replaceAll('_', ' '));
  const city = parts[parts.length - 1] ?? value;
  if (duplicateCities.has(city) && parts.length > 1) {
    return `${city} (${parts.slice(0, -1).join(' / ')})`;
  }
  return city;
}

function formatUtcOffset(date: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
    }).formatToParts(date);
    const raw = parts.find((part) => part.type === 'timeZoneName')?.value ?? '';
    if (!raw || raw === 'GMT' || raw === 'UTC') return 'UTC+00:00';
    return raw.replace(/^GMT/, 'UTC');
  } catch {
    return '';
  }
}

function formatLocalTime(date: Date, timeZone: string): string {
  try {
    return date.toLocaleTimeString(undefined, {
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function Timezone({
  zone,
  change,
  disabled,
}: {
  zone: string;
  change: (value: string) => void;
  disabled: boolean;
}) {
  const [browserZone, setBrowserZone] = useState('');
  const [nowMinute, setNowMinute] = useState<number | null>(null);

  useEffect(() => {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (detected && validTimezone(detected)) setBrowserZone(detected);
    const tick = () => setNowMinute(Math.floor(Date.now() / 60_000));
    tick();
    const timer = setInterval(tick, 15_000);
    return () => clearInterval(timer);
  }, []);

  const zones = useMemo(() => {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    const supported = intl.supportedValuesOf?.('timeZone') ?? FALLBACK_ZONES;
    return [...new Set([browserZone, zone, 'UTC', ...supported].filter(Boolean))];
  }, [browserZone, zone]);

  const options = useMemo(() => {
    const cityCounts = new Map<string, number>();
    for (const value of zones) {
      const city = value === 'UTC' ? 'UTC' : (value.split('/').pop() ?? value).replaceAll('_', ' ');
      cityCounts.set(city, (cityCounts.get(city) ?? 0) + 1);
    }
    const duplicateCities = new Set(
      [...cityCounts.entries()].filter(([, count]) => count > 1).map(([city]) => city),
    );
    const date = nowMinute !== null ? new Date(nowMinute * 60_000) : null;
    return zones.map((value) => {
      const city = zoneCity(value, duplicateCities);
      if (!date) return { value, label: city };
      const offset = formatUtcOffset(date, value);
      const time = formatLocalTime(date, value);
      return {
        value,
        label: [city, offset, time].filter(Boolean).join(' · '),
      };
    });
  }, [zones, nowMinute]);

  const currentLocalTime =
    nowMinute !== null && validTimezone(zone)
      ? formatLocalTime(new Date(nowMinute * 60_000), zone)
      : '';

  return (
    <div className="pref-zone">
      <SelectMenu
        id="workspaceTimezone"
        label="Time zone"
        searchable
        value={zone}
        disabled={disabled}
        describedBy={currentLocalTime ? 'workspaceTimezoneHelp' : undefined}
        onChange={change}
        options={options}
      />
      {currentLocalTime && (
        <p className="field-help" id="workspaceTimezoneHelp">
          Local time · {currentLocalTime} ({zone.replaceAll('_', ' ')})
        </p>
      )}
    </div>
  );
}
