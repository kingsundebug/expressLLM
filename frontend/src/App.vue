<template>
  <div class="app">
    <header class="header">
      <div class="title">
        <h1>LLM Chat</h1>
        <p class="sub">Vue3 + Vite（SSE 流式）</p>
      </div>
    </header>

    <main class="main">
      <section class="card">
        <label class="label">输入问题</label>
        <textarea
          v-model="query"
          class="textarea"
          rows="4"
          placeholder="例如：用一句话解释什么是 SSE"
          :disabled="loading"
        />

        <div class="actions">
          <button class="btn primary" :disabled="loading || !query.trim()" @click="send">
            {{ loading ? '生成中…' : '发送' }}
          </button>
          <button class="btn" :disabled="loading" @click="clear">
            清空
          </button>
        </div>

        <p v-if="error" class="error">{{ error }}</p>
      </section>

      <section class="card">
        <div class="row">
          <h2>AI 回复</h2>
          <span class="badge" :class="{ on: loading }">{{ loading ? 'streaming' : 'idle' }}</span>
        </div>
        <pre class="answer">{{ answer || '（暂无内容）' }}</pre>
      </section>
    </main>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';

const query = ref('');
const answer = ref('');
const loading = ref(false);
const error = ref('');

function clear() {
  query.value = '';
  answer.value = '';
  error.value = '';
}

async function send() {
  if (!query.value.trim() || loading.value) return;

  loading.value = true;
  answer.value = '';
  error.value = '';

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: query.value })
    });

    if (!response.ok) {
      const msg = `HTTP error: ${response.status}`;
      throw new Error(msg);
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

      // SSE 事件以空行分隔（\n\n）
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

            if ((data as any).status === 'completed') {
              // 可在此做收尾逻辑
              continue;
            }

            if (typeof (data as any).content === 'string') {
              answer.value += (data as any).content;
            }
          } catch (e) {
            // 某些模型返回可能会出现分片不完整 JSON，忽略并等待后续 buffer 拼接
            // 这里保持安静即可；需要排查时可打开 console
            // console.warn('Bad SSE json:', jsonStr, e);
          }
        }
      }
    }
  } catch (e: any) {
    error.value = e?.message || '请求失败';
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.app {
  max-width: 920px;
  margin: 0 auto;
  padding: 28px 16px 48px;
}

.header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 18px;
}

.title h1 {
  margin: 0;
  font-size: 28px;
  letter-spacing: -0.3px;
}

.sub {
  margin: 6px 0 0;
  opacity: 0.8;
}

.main {
  display: grid;
  gap: 14px;
}

.card {
  border: 1px solid rgba(128, 128, 128, 0.25);
  border-radius: 12px;
  padding: 14px;
  background: rgba(255, 255, 255, 0.02);
}

.label {
  display: block;
  margin-bottom: 8px;
  font-weight: 600;
}

.textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(128, 128, 128, 0.35);
  background: transparent;
  color: inherit;
  font: inherit;
  outline: none;
}

.textarea:focus {
  border-color: rgba(170, 59, 255, 0.8);
  box-shadow: 0 0 0 4px rgba(170, 59, 255, 0.15);
}

.actions {
  display: flex;
  gap: 10px;
  margin-top: 10px;
}

.btn {
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid rgba(128, 128, 128, 0.35);
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.btn.primary {
  border-color: rgba(170, 59, 255, 0.7);
  background: rgba(170, 59, 255, 0.12);
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.row h2 {
  margin: 0;
  font-size: 18px;
}

.badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace;
  font-size: 12px;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid rgba(128, 128, 128, 0.35);
  opacity: 0.85;
}

.badge.on {
  border-color: rgba(170, 59, 255, 0.7);
  background: rgba(170, 59, 255, 0.12);
}

.answer {
  margin: 10px 0 0;
  min-height: 120px;
  white-space: pre-wrap;
  word-break: break-word;
  padding: 12px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.06);
  border: 1px solid rgba(128, 128, 128, 0.2);
}

.error {
  margin: 10px 0 0;
  color: #d13b3b;
}
</style>

