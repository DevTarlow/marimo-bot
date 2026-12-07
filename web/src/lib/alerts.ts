import type { ScheduledReminder } from './api';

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
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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

export async function playReminderChime(): Promise<void> {
  if (!audioCtx || !audioUnlocked) return;
  try {
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    const now = audioCtx.currentTime;
    const tones = [
      { freq: 523.25, start: 0, dur: 0.22 },
      { freq: 659.25, start: 0.14, dur: 0.34 }
    ];

    for (const tone of tones) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(tone.freq, now + tone.start);

      gain.gain.setValueAtTime(0.0001, now + tone.start);
      gain.gain.exponentialRampToValueAtTime(0.065, now + tone.start + 0.025);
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
      window.focus();
      onSelect?.();
      notification.close();
    };
  } catch {
    // ignore browser notification failures
  }
}
