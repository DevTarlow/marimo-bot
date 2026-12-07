import React, { useRef } from 'react';
import { Paperclip, X } from 'lucide-react';
import type { AttachedTextFile } from '../lib/api';

export const MAX_TEXT_FILE_BYTES = 102_400; // 100 KB

const ALLOWED_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.csv',
  '.tsv',
  '.log',
  '.yaml',
  '.yml'
]);

function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

export async function readValidatedTextFile(file: File): Promise<AttachedTextFile> {
  const ext = getExtension(file.name);
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported file "${file.name}". Only plain text files (.txt, .md, .json, .csv, .tsv, .log, .yaml) are supported in v0.1.`
    );
  }

  if (file.size > MAX_TEXT_FILE_BYTES) {
    throw new Error(
      `"${file.name}" is ${Math.ceil(file.size / 1024)} KB. Maximum single-file size is 100 KB.`
    );
  }

  const content = await file.text();
  if (content.includes('\u0000')) {
    throw new Error(`"${file.name}" appears to contain binary data.`);
  }

  return { name: file.name, content };
}

interface AttachButtonProps {
  disabled?: boolean;
  onSelectFile: (file: AttachedTextFile) => void;
  onError: (msg: string) => void;
}

export const AttachTextFileButton: React.FC<AttachButtonProps> = ({
  disabled,
  onSelectFile,
  onError
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const validated = await readValidatedTextFile(file);
      onSelectFile(validated);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".txt,.md,.markdown,.json,.csv,.tsv,.log,.yaml,.yml,text/plain,text/markdown,application/json,text/csv"
        style={{ display: 'none' }}
        onChange={handleChange}
      />
      <button
        type="button"
        className="icon-btn"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
        title="Attach a plain text file (.txt, .md, .json, .csv — max 100 KB)"
        aria-label="Attach plain text file"
      >
        <Paperclip size={15} />
      </button>
    </>
  );
};

interface AttachmentPillProps {
  file: AttachedTextFile;
  onRemove: () => void;
}

export const AttachmentPill: React.FC<AttachmentPillProps> = ({ file, onRemove }) => {
  const kb = Math.max(1, Math.round(new Blob([file.content]).size / 1024));
  return (
    <div className="attachment-pill-row">
      <div className="attachment-pill">
        <Paperclip size={12} />
        <span>
          {file.name} ({kb} KB)
        </span>
        <button type="button" onClick={onRemove} aria-label="Remove attached file">
          <X size={13} />
        </button>
      </div>
    </div>
  );
};
