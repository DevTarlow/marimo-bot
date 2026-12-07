import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ChatWindow,
  getCopyButtonClassName,
  groupToolCalls,
  type ToolCallCardItem,
  type UiMessage
} from '../src/components/ChatWindow';

const noop = () => {};
const noopAsync = async () => {};

function renderChatWindow(messages: UiMessage[]): string {
  return renderToStaticMarkup(
    <ChatWindow
      messages={messages}
      isStreaming={false}
      isWrappingUp={false}
      chatNotice={null}
      greeting={null}
      dueReminders={[]}
      notificationPermission="default"
      estimatedContextTokens={450}
      contextLimitTokens={16384}
      llmStatus={{
        connected: true,
        endpoint: 'http://127.0.0.1:8080/v1',
        model: 'MiniCPM5-15B-A2.5B',
        models: ['MiniCPM5-15B-A2.5B']
      }}
      checkingConnection={false}
      attachedFile={null}
      onAttachFile={noop}
      onSendMessage={noop}
      onResendMessage={noop}
      onStopStreaming={noop}
      onNewChat={noop}
      onWrapUpChat={noop}
      onConfirmTool={noop}
      onApplyPreset={noopAsync}
      onRetryConnection={noop}
      onOpenMemory={noop}
      onCompleteDueReminder={noopAsync}
      onSnoozeDueReminder={noopAsync}
      onEnableAlerts={noopAsync}
      onDismissGreeting={noop}
    />
  );
}

describe('ChatWindow tool-pill grouping', () => {
  it('collapses adjacent completed/errored calls for the same tool and leaves pending_confirm ungrouped', () => {
    const calls: ToolCallCardItem[] = [
      {
        toolCallId: 'c1',
        toolName: 'remove_reminder',
        arguments: { query: 'first' },
        status: 'completed',
        result: 'Removed first'
      },
      {
        toolCallId: 'c2',
        toolName: 'remove_reminder',
        arguments: { query: 'second' },
        status: 'completed',
        result: 'Removed second'
      },
      {
        toolCallId: 'c3',
        toolName: 'remove_reminder',
        arguments: { query: 'third' },
        status: 'error',
        result: 'Not found'
      },
      {
        toolCallId: 'c4',
        runId: 'run-1',
        toolName: 'fetch',
        serverName: 'Local Web Fetch',
        source: 'mcp',
        arguments: { url: 'https://example.com' },
        status: 'pending_confirm'
      }
    ];

    const grouped = groupToolCalls(calls);
    assert.equal(grouped.length, 2);
    assert.equal(grouped[0].kind, 'group');
    if (grouped[0].kind === 'group') {
      assert.equal(grouped[0].toolName, 'remove_reminder');
      assert.equal(grouped[0].items.length, 3);
    }
    assert.equal(grouped[1].kind, 'single');
    if (grouped[1].kind === 'single') {
      assert.equal(grouped[1].item.status, 'pending_confirm');
    }

    const html = renderChatWindow([
      {
        id: 'm1',
        role: 'assistant',
        content: 'Cleaned up reminders.',
        toolCalls: calls
      }
    ]);

    assert.ok(html.includes('remove_reminder ×3'));
    assert.ok(html.includes('2 done, 1 error'));
    assert.ok(html.includes('#1'));
    assert.ok(html.includes('#2'));
    assert.ok(html.includes('#3'));
    assert.ok(html.includes('Removed first'));
    assert.ok(html.includes('Not found'));
    assert.ok(html.includes('class="tool-card pending"'));
    assert.ok(html.includes('Needs confirmation'));
    assert.ok(html.includes('Always allow'));
  });
});

describe('ChatWindow message action copy and hover state', () => {
  it('adds .copied class when copied and hides .msg-action-btn until hover/focus/copied', async () => {
    assert.equal(getCopyButtonClassName(false), 'msg-action-btn');
    assert.equal(getCopyButtonClassName(true), 'msg-action-btn copied');

    const html = renderChatWindow([
      {
        id: 'u1',
        role: 'user',
        content: 'Mark call done'
      },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Saved your note.',
        savedFiles: ['MEMORY.md']
      }
    ]);

    assert.ok(html.includes('class="msg-action-btn"'));
    assert.ok(html.includes('Resend'));
    assert.ok(html.includes('Saved →'));

    const css = await fs.readFile(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
    assert.match(css, /\.msg-action-btn\s*\{\s*opacity:\s*0;\s*pointer-events:\s*none;\s*\}/);
    assert.match(
      css,
      /\.msg-row:hover\s+\.msg-action-btn,\s*\.msg-row:focus-within\s+\.msg-action-btn,\s*\.msg-action-btn\.copied\s*\{/
    );
  });
});
