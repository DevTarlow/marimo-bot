import React, { useEffect, useState } from 'react';
import { CalendarPlus, Check, RotateCcw, Save, Trash2, X } from 'lucide-react';
import {
  clearCompletedReminders,
  getMemoryFile,
  getMemoryList,
  restoreDefaultSoul,
  saveMemoryFile,
  type MemoryFileEntry
} from '../lib/api';

interface MemoryDrawerProps {
  open: boolean;
  initialPath?: string;
  refreshKey?: number;
  onClose: () => void;
}

export function todayNotePath(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `notes/${y}-${m}-${d}.md`;
}

export const MemoryDrawer: React.FC<MemoryDrawerProps> = ({
  open,
  initialPath = 'MEMORY.md',
  refreshKey = 0,
  onClose
}) => {
  const [files, setFiles] = useState<MemoryFileEntry[]>([]);
  const [activePath, setActivePath] = useState(initialPath);
  const [content, setContent] = useState('');
  const [loadedContent, setLoadedContent] = useState('');
  const [diskChanged, setDiskChanged] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clearingCompleted, setClearingCompleted] = useState(false);
  const [restoringSoul, setRestoringSoul] = useState(false);
  const [confirmRestoreSoul, setConfirmRestoreSoul] = useState(false);
  const [soulIsDefault, setSoulIsDefault] = useState(true);
  const [savedNotice, setSavedNotice] = useState(false);
  const [restoredNotice, setRestoredNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isDirty = content !== loadedContent;
  const hasCompletedReminders =
    activePath === 'REMINDERS.md' && /^\s*-\s*\[[xX]\](?:\s+.*)?$/m.test(content);
  const isSoulAlreadyDefault = activePath === 'SOUL.md' && soulIsDefault && !isDirty;

  const loadListAndFile = async (targetPath: string, background = false) => {
    if (!background) {
      setLoading(true);
    }
    setError(null);
    try {
      const list = await getMemoryList();
      const nextFiles =
        targetPath.startsWith('notes/') && !list.files.some((f) => f.path === targetPath)
          ? [
              ...list.files.filter((f) => f.kind === 'core'),
              {
                path: targetPath,
                label: targetPath.replace(/^notes\/|\.md$/g, ''),
                kind: 'note' as const
              },
              ...list.files.filter((f) => f.kind === 'note')
            ]
          : list.files;
      setFiles(nextFiles);
      const fileData = await getMemoryFile(targetPath);
      setActivePath(targetPath);
      if (targetPath === 'SOUL.md' && typeof fileData.isDefault === 'boolean') {
        setSoulIsDefault(fileData.isDefault);
      }
      if (background && isDirty) {
        if (fileData.content !== loadedContent) {
          setDiskChanged(true);
        }
      } else {
        setContent(fileData.content);
        setLoadedContent(fileData.content);
        setDiskChanged(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!background) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (open) {
      setSavedNotice(false);
      setRestoredNotice(false);
      setConfirmRestoreSoul(false);
      setDiskChanged(false);
      setActivePath(initialPath);
      loadListAndFile(initialPath, false);
    }
  }, [open, initialPath]);

  useEffect(() => {
    if (open && refreshKey > 0) {
      loadListAndFile(activePath, true);
    }
  }, [refreshKey]);

  if (!open) return null;

  const handleSelect = async (filePath: string) => {
    setLoading(true);
    setError(null);
    setSavedNotice(false);
    setRestoredNotice(false);
    setConfirmRestoreSoul(false);
    setDiskChanged(false);
    try {
      const data = await getMemoryFile(filePath);
      setActivePath(filePath);
      if (filePath === 'SOUL.md' && typeof data.isDefault === 'boolean') {
        setSoulIsDefault(data.isDefault);
      }
      setContent(data.content);
      setLoadedContent(data.content);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleOpenToday = async () => {
    const today = todayNotePath();
    await handleSelect(today);
    if (!files.some((f) => f.path === today)) {
      setFiles((prev) => [
        ...prev.filter((f) => f.kind === 'core'),
        { path: today, label: today.replace(/^notes\/|\.md$/g, ''), kind: 'note' },
        ...prev.filter((f) => f.kind === 'note')
      ]);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await saveMemoryFile(activePath, content);
      if (activePath === 'SOUL.md' && typeof saved.isDefault === 'boolean') {
        setSoulIsDefault(saved.isDefault);
      }
      const list = await getMemoryList();
      setFiles(list.files);
      setLoadedContent(content);
      setDiskChanged(false);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreDefaultSoul = async () => {
    if (!confirmRestoreSoul) {
      setConfirmRestoreSoul(true);
      return;
    }
    setConfirmRestoreSoul(false);
    setRestoringSoul(true);
    setError(null);
    setSavedNotice(false);
    try {
      const restored = await restoreDefaultSoul();
      const list = await getMemoryList();
      setFiles(list.files);
      setContent(restored.content);
      setLoadedContent(restored.content);
      setSoulIsDefault(true);
      setDiskChanged(false);
      setRestoredNotice(true);
      setTimeout(() => setRestoredNotice(false), 1800);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestoringSoul(false);
    }
  };

  const handleClearCompleted = async () => {
    setClearingCompleted(true);
    setError(null);
    setSavedNotice(false);
    try {
      if (isDirty) {
        await saveMemoryFile('REMINDERS.md', content);
      }
      await clearCompletedReminders();
      await loadListAndFile('REMINDERS.md', false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setClearingCompleted(false);
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <aside className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <h3>Markdown Memory</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close memory drawer">
            <X size={16} />
          </button>
        </div>

        <div className="panel-body">
          <div className="tabs-row">
            {files.map((f) => (
              <button
                key={f.path}
                type="button"
                className={`pill-btn ${activePath === f.path ? 'active' : ''}`}
                onClick={() => handleSelect(f.path)}
              >
                {f.label}
              </button>
            ))}
            <button
              type="button"
              className="pill-btn"
              onClick={handleOpenToday}
              title="Open or create today's daily note"
            >
              <CalendarPlus size={12} />
              Today
            </button>
          </div>

          {error && <div className="inline-error">{error}</div>}
          {diskChanged && (
            <div className="inline-notice" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span>Updated by Marimo on disk while you had unsaved edits.</span>
              <button
                type="button"
                className="mini-action-btn"
                onClick={() => loadListAndFile(activePath, false)}
              >
                Reload
              </button>
            </div>
          )}

          <div className="field-group" style={{ flex: 1 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <label>{activePath}</label>
              {activePath === 'SOUL.md' && (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {confirmRestoreSoul && (
                    <button
                      type="button"
                      className="mini-action-btn"
                      onClick={() => setConfirmRestoreSoul(false)}
                      disabled={restoringSoul}
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    className={`mini-action-btn ${confirmRestoreSoul ? 'btn-danger' : ''}`}
                    onClick={handleRestoreDefaultSoul}
                    disabled={loading || saving || restoringSoul || isSoulAlreadyDefault}
                    title={
                      confirmRestoreSoul
                        ? 'Click again to overwrite data/SOUL.md with the built-in default'
                        : 'Restore data/SOUL.md to the built-in default'
                    }
                  >
                    {restoredNotice ? <Check size={11} /> : <RotateCcw size={11} />}
                    {restoredNotice
                      ? 'Restored'
                      : restoringSoul
                        ? 'Restoring...'
                        : confirmRestoreSoul
                          ? 'Confirm restore?'
                          : 'Restore default'}
                  </button>
                </div>
              )}
              {activePath === 'REMINDERS.md' && (
                <button
                  type="button"
                  className="mini-action-btn"
                  onClick={handleClearCompleted}
                  disabled={loading || saving || clearingCompleted || !hasCompletedReminders}
                  title="Remove completed (- [x]) reminders from data/REMINDERS.md"
                >
                  <Trash2 size={11} />
                  {clearingCompleted ? 'Clearing...' : 'Clear completed'}
                </button>
              )}
            </div>
            <textarea
              className="code-textarea"
              value={content}
              disabled={loading}
              onChange={(e) => setContent(e.target.value)}
              placeholder={loading ? 'Loading...' : 'Empty Markdown file'}
              style={{ flex: 1 }}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="muted-note">Stored locally in data/{activePath}</span>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSave}
              disabled={saving || loading || restoringSoul}
            >
              {savedNotice ? <Check size={14} /> : <Save size={14} />}
              {savedNotice ? 'Saved' : saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};
