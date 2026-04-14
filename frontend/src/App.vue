<template>
  <div class="page-bg">
    <div class="layout">
      <aside class="sidebar">
        <div class="sidebar-header">
          <h2>会话</h2>
          <button class="new-btn" :disabled="loading" @click="createConversation">+ 新建</button>
        </div>
        <div class="conversation-list">
          <button
            v-for="item in conversations"
            :key="item.id"
            class="conversation-item"
            :class="{ active: item.id === activeConversationId }"
            :disabled="loading"
            @click="switchConversation(item.id)"
          >
            <div class="conversation-title">{{ item.title }}</div>
            <div class="conversation-meta">{{ item.messages.length }} 条消息</div>
          </button>
        </div>
      </aside>

      <div class="chat-page">
        <header class="chat-header">
          <h1>AI 助手</h1>
          <span class="status" :class="{ on: loading }">{{ loading ? '思考中' : '就绪' }}</span>
        </header>

        <main ref="chatMainRef" class="chat-main">
          <div v-if="currentMessages.length === 0" class="empty">开始一段新对话</div>
          <div
            v-for="(msg, idx) in currentMessages"
            :key="`${msg.role}-${idx}`"
            class="message-row"
            :class="msg.role"
          >
            <div class="avatar">{{ msg.role === 'user' ? '你' : 'AI' }}</div>
            <pre class="bubble">{{ msg.content || (msg.role === 'assistant' && loading ? '...' : '') }}</pre>
          </div>
        </main>

        <footer class="chat-input">
          <p v-if="error" class="error">{{ error }}</p>
          <div class="input-panel">
            <textarea
              v-model="query"
              class="textarea"
              rows="3"
              placeholder="给 AI 发送消息（Enter 发送，Shift+Enter 换行）"
              :disabled="loading"
              @keydown="onInputKeydown"
            />
            <div class="input-actions">
              <button class="clear-btn" :disabled="loading" @click="clearCurrentConversation">清空</button>
              <button v-if="loading" class="stop-btn" @click="stopGenerating">停止</button>
              <button class="send-btn" :disabled="loading || !query.trim()" @click="send">发送</button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';

type ChatMessage = { role: 'user' | 'assistant'; content: string };
type Conversation = { id: string; title: string; messages: ChatMessage[] };

const query = ref('');
const loading = ref(false);
const error = ref('');
const chatMainRef = ref<HTMLElement | null>(null);
const currentAbortController = ref<AbortController | null>(null);
const conversations = ref<Conversation[]>([
  { id: `conv_${Date.now()}`, title: '新会话 1', messages: [] }
]);
const activeConversationId = ref(conversations.value[0].id);

const currentConversation = computed(() =>
  conversations.value.find((item) => item.id === activeConversationId.value)
);
const currentMessages = computed(() => currentConversation.value?.messages ?? []);

function isToolProgressMessage(content: string) {
  return content.startsWith('正在执行：') || content.startsWith('执行完毕：');
}

function createConversation() {
  const id = `conv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const title = `新会话 ${conversations.value.length + 1}`;
  conversations.value.unshift({ id, title, messages: [] });
  activeConversationId.value = id;
  query.value = '';
  error.value = '';
}

function switchConversation(id: string) {
  activeConversationId.value = id;
  query.value = '';
  error.value = '';
}

function clearCurrentConversation() {
  const conv = currentConversation.value;
  if (!conv) return;
  conv.messages = [];
  query.value = '';
  error.value = '';
}

async function scrollToBottom() {
  await nextTick();
  if (chatMainRef.value) {
    chatMainRef.value.scrollTop = chatMainRef.value.scrollHeight;
  }
}

function onInputKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void send();
  }
}

async function send() {
  if (!query.value.trim() || loading.value) return;
  const conv = currentConversation.value;
  if (!conv) return;

  const userText = query.value.trim();
  loading.value = true;
  error.value = '';
  query.value = '';

  conv.messages.push({ role: 'user', content: userText });
  if (conv.messages.length === 1) {
    conv.title = userText.slice(0, 16) || conv.title;
  }
  const assistantIndex = conv.messages.push({ role: 'assistant', content: '' }) - 1;
  await scrollToBottom();

  try {
    const abortController = new AbortController();
    currentAbortController.value = abortController;
    const response = await fetch('/api/chat', {
      method: 'POST',
      signal: abortController.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: userText,
        sessionId: activeConversationId.value,
      })
    });

    if (!response.ok) {
      throw new Error(`HTTP error: ${response.status}`);
    }

    if (!response.body) {
      throw new Error('当前浏览器不支持 ReadableStream');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop() ?? '';

      for (const evt of events) {
        const lines = evt.split('\n');
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;

          try {
            const data = JSON.parse(jsonStr) as
              | { status?: 'started' | 'completed'; content?: string; error?: string }
              | Record<string, unknown>;

            if (typeof (data as any).error === 'string') {
              error.value = (data as any).error;
            }
            if ((data as any).status === 'completed') continue;

            if (typeof (data as any).content === 'string') {
              const content = (data as any).content as string;
              if (isToolProgressMessage(content)) continue;
              conv.messages[assistantIndex].content += content;
              await scrollToBottom();
            }
          } catch {
            // ignore chunk parse error and wait next chunk
          }
        }
      }
    }
  } catch (e: any) {
    if (e?.name === 'AbortError') {
      return;
    }
    error.value = e?.message || '请求失败';
  } finally {
    currentAbortController.value = null;
    loading.value = false;
  }
}

async function stopGenerating() {
  const sessionId = activeConversationId.value;
  try {
    currentAbortController.value?.abort();
    await fetch('/api/chat/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    });
  } catch {
    // 停止失败时保持静默，避免干扰用户继续对话
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.page-bg {
  min-height: 100vh;
  background: #f5f7fb;
  padding: 24px;
  box-sizing: border-box;
}

.layout {
  width: min(1280px, 100%);
  margin: 0 auto;
  height: calc(100vh - 48px);
  display: grid;
  grid-template-columns: 280px 1fr;
  gap: 14px;
}

.sidebar {
  border: 1px solid #e6ebf2;
  border-radius: 16px;
  background: #fff;
  display: grid;
  grid-template-rows: auto 1fr;
  overflow: hidden;
}

.sidebar-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 12px;
  border-bottom: 1px solid #edf1f7;
}

.sidebar-header h2 {
  margin: 0;
  font-size: 15px;
}

.new-btn {
  border: none;
  background: #2563eb;
  color: #fff;
  border-radius: 8px;
  height: 30px;
  padding: 0 10px;
  cursor: pointer;
}

.conversation-list {
  padding: 8px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.conversation-item {
  text-align: left;
  border: 1px solid #e7ecf3;
  background: #fff;
  border-radius: 10px;
  padding: 10px;
  cursor: pointer;
}

.conversation-item.active {
  border-color: #bfd4ff;
  background: #eef4ff;
}

.conversation-title {
  font-size: 14px;
  color: #111827;
}

.conversation-meta {
  font-size: 12px;
  color: #6b7280;
  margin-top: 4px;
}

.chat-page {
  width: 100%;
  height: 100%;
  display: grid;
  grid-template-rows: 64px 1fr auto;
  border: 1px solid #e6ebf2;
  border-radius: 16px;
  overflow: hidden;
  background: #ffffff;
  box-shadow: 0 10px 30px rgba(17, 24, 39, 0.06);
}

.chat-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 20px;
  border-bottom: 1px solid #edf1f7;
  background: #fff;
}

.chat-header h1 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: #111827;
}

.status {
  font-size: 12px;
  color: #6b7280;
}

.status.on {
  color: #2563eb;
}

.chat-main {
  padding: 20px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  background: #fafbff;
}

.message-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.message-row.user {
  flex-direction: row-reverse;
}

.avatar {
  width: 32px;
  height: 32px;
  border-radius: 10px;
  border: 1px solid #dbe2ea;
  background: #ffffff;
  display: grid;
  place-items: center;
  color: #4b5563;
  font-size: 12px;
  flex-shrink: 0;
}

.bubble {
  margin: 0;
  max-width: min(760px, 78%);
  white-space: pre-wrap;
  word-break: break-word;
  border-radius: 14px;
  border: 1px solid #e4e9f1;
  background: #fff;
  padding: 12px 14px;
  color: #111827;
  line-height: 1.6;
  font-size: 14px;
}

.message-row.user .bubble {
  background: #eaf2ff;
  border-color: #cfe0ff;
}

.empty {
  margin: auto;
  color: #9ca3af;
  font-size: 14px;
}

.chat-input {
  padding: 14px 18px 16px;
  border-top: 1px solid #edf1f7;
  background: #fff;
}

.input-panel {
  border: 1px solid #dbe3ee;
  border-radius: 14px;
  background: #fff;
  padding: 10px;
}

.textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 72px;
  max-height: 220px;
  border: none;
  outline: none;
  resize: none;
  font: inherit;
  color: #111827;
  background: transparent;
  line-height: 1.6;
}

.input-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 6px;
}

.send-btn,
.clear-btn,
.stop-btn {
  height: 34px;
  padding: 0 14px;
  border-radius: 8px;
  border: none;
  cursor: pointer;
}

.send-btn {
  background: #2563eb;
  color: #fff;
}

.clear-btn {
  background: #f3f4f6;
  color: #374151;
}

.stop-btn {
  background: #ef4444;
  color: #fff;
}

.send-btn:disabled,
.clear-btn:disabled,
.stop-btn:disabled,
.new-btn:disabled,
.conversation-item:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.error {
  margin: 0 0 8px;
  color: #dc2626;
  font-size: 13px;
}
</style>


