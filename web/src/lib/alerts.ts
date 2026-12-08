import type { NotificationSound, ScheduledReminder } from './api';

let audioCtx: AudioContext | null = null;
let audioUnlocked = false;

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function unlockAudio(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return false;

  try {
    if (!audioCtx) {
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    audioUnlocked = audioCtx.state === 'running';
    return audioUnlocked;
  } catch {
    return false;
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission !== 'default') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

interface ToneSpec {
  freq: number;
  start: number;
  dur: number;
  type?: OscillatorType;
  gainScale?: number;
}

function getSoundTones(sound: NotificationSound): ToneSpec[] {
  switch (sound) {
    case 'bell':
      return [
        { freq: 440, start: 0, dur: 0.45, type: 'sine', gainScale: 1 },
        { freq: 880, start: 0, dur: 0.25, type: 'sine', gainScale: 0.35 }
      ];
    case 'soft-ping':
      return [{ freq: 587.33, start: 0, dur: 0.2, type: 'triangle', gainScale: 0.9 }];
    case 'chime':
      return [
        { freq: 523.25, start: 0, dur: 0.22, type: 'sine', gainScale: 0.9 },
        { freq: 659.25, start: 0.14, dur: 0.34, type: 'sine', gainScale: 1 }
      ];
    case 'none':
      return [];
  }
}

export async function playReminderChime(
  sound: NotificationSound = 'chime',
  volume = 70
): Promise<void> {
  if (sound === 'none' || volume <= 0) return;
  if (!audioCtx || !audioUnlocked) return;

  const tones = getSoundTones(sound);
  if (tones.length === 0) return;

  const clampedVol = Math.min(100, Math.max(0, volume));
  const basePeakGain = (clampedVol / 100) * 0.14;

  try {
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    const now = audioCtx.currentTime;

    for (const tone of tones) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = tone.type ?? 'sine';
      osc.frequency.setValueAtTime(tone.freq, now + tone.start);

      const peak = Math.max(0.0002, basePeakGain * (tone.gainScale ?? 1));
      gain.gain.setValueAtTime(0.0001, now + tone.start);
      gain.gain.exponentialRampToValueAtTime(peak, now + tone.start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.start + tone.dur);

      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + tone.start);
      osc.stop(now + tone.start + tone.dur + 0.02);
    }
  } catch {
    // ignore audio playback restrictions
  }
}

export async function previewReminderSound(
  sound: NotificationSound,
  volume: number
): Promise<void> {
  const unlocked = await unlockAudio();
  if (unlocked) {
    await playReminderChime(sound, volume);
  }
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.__TAURI_INTERNALS__?.invoke === 'function'
  );
}

async function invokeTauriCommand(cmd: string, args?: Record<string, unknown>): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await window.__TAURI_INTERNALS__?.invoke?.(cmd, args);
  } catch {
    // ignore desktop IPC failures
  }
}

export function focusDesktopWindow(): void {
  if (typeof window !== 'undefined') {
    window.focus();
  }
  void invokeTauriCommand('focus_main_window');
}

export function syncTrayDueCount(count: number): void {
  void invokeTauriCommand('set_tray_due_count', { count });
}

export function showDueNotifications(
  items: ScheduledReminder[],
  onSelect?: () => void
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted' || items.length === 0) return;

  const title =
    items.length === 1 ? `Reminder due: ${items[0].task}` : `${items.length} reminders due`;
  const body =
    items.length === 1
      ? `Scheduled for ${items[0].dueLabel}`
      : items.map((i) => `${i.task} (${i.dueLabel})`).join('\n');

  try {
    const notification = new Notification(title, {
      body,
      tag: 'marimo-due-reminder'
    });
    notification.onclick = () => {
      focusDesktopWindow();
      onSelect?.();
      notification.close();
    };
  } catch {
    // ignore browser notification failures
  }
}
