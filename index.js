require('dotenv').config();// 加载 .env
const express = require('express');
const app = express();
// 从环境变量中读取大模型服务配置
const API_BASE_URL = process.env.API_BASE_URL; // 例如: https://ark.cn-beijing.volces.com/api/v3
const ARK_API_KEY = process.env.ARK_API_KEY;   // 你的 Ark API Key
const MODEL_NAME = process.env.MODEL_NAME || 'ep-your-model-id';
const PORT = process.env.PORT || 3000;
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL
const RETRIEVAL_TOP_K = process.env.RETRIEVAL_TOP_K
const RETRIEVAL_SCORE_THRESHOLD = process.env.RETRIEVAL_SCORE_THRESHOLD
const MEMORY_MAX_MESSAGES = Number(process.env.MEMORY_MAX_MESSAGES || 12)
const MEMORY_KEEP_RECENT = Number(process.env.MEMORY_KEEP_RECENT || 6)
const { AlibabaTongyiEmbeddings } = require("@langchain/community/embeddings/alibaba_tongyi");
const { FaissStore } = require('@langchain/community/vectorstores/faiss');
const { dbPath } = require('./constants');
const toolsMap = require('./tools');// 引入工具集
require('./init-vector-db'); // 初始化向量数据库
const { z } = require('zod/v4');
// 向量化
const embeddings = new AlibabaTongyiEmbeddings({
  modelName: EMBEDDING_MODEL,
  apiKey:ARK_API_KEY,
  batchSize: 10
});
// 中间件：解析 JSON 请求体
app.use(express.json());

// 简单健康检查路由
app.get('/', (req, res) => {
  res.send('Express 服务已启动！');
});

// 示例 API 路由
app.get('/api/hello', (req, res) => {
  res.json({ message: 'Hello from Express!' });
});

// 校验聊天请求体的中间件
function validateChatRequest(req, res, next) {
  const { query } = req.body || {};

  if (typeof query !== 'string' || !query.trim()) {
    return res.status(400).json({ error: '参数 query 必须是非空字符串' });
  }

  if (!API_BASE_URL || !ARK_API_KEY) {
    return res.status(500).json({ error: '服务端未配置 API_BASE_URL 或 ARK_API_KEY 环境变量' });
  }

  next();
}
// 会话记忆：按 sessionId 隔离，避免用户之间串上下文
const sessionMemory = new Map()
// 正在进行中的会话请求控制器，用于“停止生成”
const activeChatControllers = new Map()

function getSessionId(req) {
  const fromBody = req.body?.sessionId
  const fromHeader = req.headers['x-session-id']
  const raw = String(fromBody || fromHeader || req.ip || 'default').trim()
  return raw || 'default'
}

function getOrCreateSession(sessionId) {
  if (!sessionMemory.has(sessionId)) {
    sessionMemory.set(sessionId, {
      historyMessages: [],
      summarizeContent: '',
      updatedAt: Date.now(),
    })
  }
  const session = sessionMemory.get(sessionId)
  session.updatedAt = Date.now()
  return session
}

function isAbortError(error) {
  return error?.name === 'AbortError' || String(error?.message || '').toLowerCase().includes('aborted')
}

function formatMessagesForSummary(messages) {
  return messages.map((item) => `# ${item.role}：${item.content}`).join('\n')
}

// 上下文限制:LLM 的输入输出上下文 token 是有限的。大模型的上下文 token 限制 是指模型在每次生成或推理时，能够处理的最大输入和输出文本片段的长度（用 tokens 表示）。如果输入和输出的总长度超过这个限制，模型将无法正常处理，会报错或截断部分内容。
const summarizeSessionMessages = async (prevSummary, messages) => {
  if (!messages.length) return prevSummary
  const response = await fetch(`${API_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ARK_API_KEY}`
    },
    body: JSON.stringify({
      model: MODEL_NAME,
      messages: [
        {
          "role": "system", 
          "content": `
            ## 角色
            你是一个专业的摘要总结大师，你能够根据用户的历史对话内容，总结出用户的重点和核心内容
            ## 历史对话
            这是历史对话的总结：${prevSummary}
            这是新一轮的对话内容：${formatMessagesForSummary(messages)}
           
            ## 输出规范
            你只需要输出总结的内容，不需要输出其他内容
           `
        },
      ],
      stream: false
    })
  });
  if (!response.ok) {
    throw new Error(`summary HTTP error! status: ${response.status}`)
  }
  const parsed = await response.json()
  return parsed?.choices?.[0]?.message?.content?.trim() || prevSummary
}
app.post('/api/chat', validateChatRequest, async (req, res) => {
  const sessionId = getSessionId(req)
  const abortController = new AbortController()
  const closeHandler = () => abortController.abort()
  activeChatControllers.set(sessionId, abortController)
  res.on('close', closeHandler)

  try {
    const { query } = req.body;
    const session = getOrCreateSession(sessionId)
    // 记录用户输入
    session.historyMessages.push({ role: 'user', content: query });
    // 加载向量数据库 
    const vectorStore = await FaissStore.load(dbPath, embeddings);
    // 检索相关内容（带分数），相似度太低则不参考
    const topK = Number(RETRIEVAL_TOP_K || 2);
    const scoreThreshold = Number(RETRIEVAL_SCORE_THRESHOLD || 0);
    const resultsWithScore = await vectorStore.similaritySearchWithScore(query, topK);
    // FaissStore 的 score 通常是“距离/不相似度”，越小越相关；设阈值后过滤掉太差的结果
    const filtered = scoreThreshold > 0
      ? resultsWithScore.filter(([, score]) => score <= scoreThreshold)
      : resultsWithScore;
    // 拼接相关内容      
    const externalContent = filtered.map(([doc]) => doc.pageContent).join('\n')

    // 获取tools
    const tools = Array.from(toolsMap.values()).map(({fun,...item}) => ({
      ...item,
      parameters:z.toJSONSchema(item.function.parameters)
    }))

    // 设置SSE响应头
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    // 发送初始数据
    res.write('data: {"status": "started"}\n\n');


    // 调用大模型 API 并以流式方式返回结果
    const response = await fetch(`${API_BASE_URL}/chat/completions`, {
      method: 'POST',
      signal: abortController.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ARK_API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL_NAME,
        messages: [
          {
            role: 'system',
            content:  `
              ## 角色
              你是一个高级的个人助手，你能够根据用户的问题，给出详细、准确的回答。你拥有丰富的知识库，能够回答用户关于各种问题。
              ## 历史对话
              ${session.summarizeContent}
              ## 参考内容
              你可以基于这些参考内容回答用户的问题： ${externalContent}
              ## 任务
              请根据用户的问题，给出详细、准确的回答。
              如果用户在询问天气，但没有明确给出城市/区县，请先追问用户“你想查询哪个城市或区县？”。
              未获取城市前，不要调用天气工具。
              如果用户给了更具体的区县（例如西湖区、望江县），调用天气工具时优先传具体区县信息。
              ## 输出规范
              -言简意赅，不需要太多废话。
           `
          },
        ...session.historyMessages.slice(-MEMORY_MAX_MESSAGES),
        ],
        stream: true,
        tools,
      })
    });
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const aiResponse = await handleSseResponse(res, response.body);
    // 记录助手回复
    if(aiResponse) {
      if(aiResponse.type === 'tool') {
        const tool = toolsMap.get(aiResponse.functionName)
        if(tool) {
          const toolCallId = aiResponse.toolCallId || `toolcall_${Date.now()}`
          // 工具调用参数是中间态，不应作为普通 assistant 文本写入历史
          session.historyMessages.push({
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: toolCallId,
                type: 'function',
                function: {
                  name: aiResponse.functionName,
                  arguments: aiResponse.content || '{}'
                }
              }
            ]
          })
          let args = {}
          try {
            args = JSON.parse(aiResponse.content || '{}')
          } catch {
            args = {}
          }
          if (aiResponse.functionName === 'getWeather') {
            const hasLocation = String(args?.location || '').trim()
            const hasCity = String(args?.city || '').trim()
            if (!hasLocation && !hasCity) {
              args = { ...args, location: query }
            }
          }
          const result = await tool.fun(args)
          const toolMessages = (Array.isArray(result) ? result : [result]).map((item) => ({
            role: 'tool',
            tool_call_id: toolCallId,
            content: item?.content ?? ''
          }))
          const toolOutputText = toolMessages.map((item) => item.content).filter(Boolean).join('\n')
          session.historyMessages.push(...toolMessages)


          const secondResponse = await fetch(`${API_BASE_URL}/chat/completions`, {
            method: 'POST',
            signal: abortController.signal,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${ARK_API_KEY}`
            },
            body: JSON.stringify({
              model: MODEL_NAME,
              messages: [
                {
                  role: 'system',
                  content: `
                    ## 角色
                    你是一个专业的高级个人助手，你能够根据用户的问题，给出详细、准确的回答。你拥有丰富的知识库，能够回答用户关于各种问题。
                    ## 历史对话
                    ${session.summarizeContent}
                    ## 参考内容
                    你可以基于这些参考内容回答用户的问题： ${externalContent}
                    ## 任务
                    请根据用户的问题，给出详细、准确的回答。
                    如果用户在询问天气，但没有明确给出城市/区县，请先追问用户“你想查询哪个城市或区县？”。
                    未获取城市前，不要调用天气工具。
                    如果用户给了更具体的区县（例如西湖区、望江县），调用天气工具时优先传具体区县信息。
                    ## 输出规范
                    -关于代码的问题，你能按照“设计思路”、“代码实现”两个维度来回答。
                    -关于其他问题，你可以拒绝回答。
                 `
                },
                ...session.historyMessages.slice(-MEMORY_MAX_MESSAGES)
              ],
              stream: true
            })
          });

          if (!secondResponse.ok) {
            throw new Error(`HTTP error! status: ${secondResponse.status}`)
          }

          const secondAiResponse = await handleSseResponse(res, secondResponse.body)
          if (secondAiResponse) {
            const finalText = String(secondAiResponse.content || '').trim()
            if (finalText) {
              session.historyMessages.push({ role: 'assistant', content: secondAiResponse.content })
            } else if (toolOutputText) {
              // 兜底：二次总结偶发空响应时，直接输出工具结果，避免客户端空白
              res.write(`data: {"content": "${escapeSse(toolOutputText)}"}\n\n`)
              session.historyMessages.push({ role: 'assistant', content: toolOutputText })
            }
          }
        }
      } else {
        session.historyMessages.push({ role: 'assistant', content: aiResponse.content });
      }
    }
    // 后置总结：当历史过长才增量压缩，保留最近几轮细节
    if (session.historyMessages.length > MEMORY_MAX_MESSAGES) {
      const keepCount = Math.max(2, MEMORY_KEEP_RECENT)
      const splitIndex = Math.max(0, session.historyMessages.length - keepCount)
      const toSummarize = session.historyMessages.slice(0, splitIndex)
      const toKeep = session.historyMessages.slice(splitIndex)
      summarizeSessionMessages(session.summarizeContent, toSummarize)
        .then((nextSummary) => {
          session.summarizeContent = nextSummary
          session.historyMessages = toKeep
        })
        .catch((e) => {
          console.error('总结历史失败:', e?.message || e);
        })
    }

    // 显式结束 SSE（否则前端 reader.read() 不会 done，按钮会一直“生成中”）
    res.write('data: {"status": "completed"}\n\n');
    res.end();
  }
  catch (error) {
    if (isAbortError(error)) {
      // 用户主动中断时不返回错误给客户端
      if (!res.writableEnded) {
        res.write('data: {"status": "completed"}\n\n');
        res.end();
      }
      return
    }
    console.error('调用API时出错:', error.message);
    res.write(`data: {"error": "抱歉，发生了错误: ${error.message}"}\n\n`);
    res.end();
  }
  finally {
    activeChatControllers.delete(sessionId)
    res.off('close', closeHandler)
  }
});

app.post('/api/chat/stop', (req, res) => {
  const sessionId = getSessionId(req)
  const controller = activeChatControllers.get(sessionId)
  if (controller) {
    controller.abort()
    activeChatControllers.delete(sessionId)
    return res.json({ ok: true, stopped: true })
  }
  return res.json({ ok: true, stopped: false })
})

// 处理大模型返回的 SSE 响应流
async function handleSseResponse(res = {write: () => {}}, stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let content = '';
  let type = 'assistant'
  let functionName = ''
  let toolCallId = ''
  try {
    while (true) {
      // 循环读取 LLM 服务推送过来的数据
      const { done, value } = await reader.read();
      if (done) {
        break
      };

      const chunk = decoder.decode(value, { stream: true });
      const lines = chunk.split('\n').filter(line => line.trim());

      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        
        const data = line.slice(5).trim();
        if (data === '[DONE]') {
          res.write('data: {"status": "completed"}\n\n');
          continue
        }
        // 解析数据
        try {
          const parsed = JSON.parse(data);

          // 这里根据大模型实际返回的字段结构进行适配
          // 假设返回格式为 { choices: [ { delta: { content: 'xxx' } } ] }
          const reply  = parsed?.choices?.[0]?.delta?.content;
          const toolsCall = parsed?.choices?.[0]?.delta?.tool_calls;
          if (reply) {
            // 将数据拼接成我们需要的格式传递给前端
            res.write(`data: {"content": "${escapeSse(reply)}"}\n\n`);
            content += reply;
          }else if(toolsCall) {
            const arguments = toolsCall[0]?.function?.arguments
            const name = toolsCall[0]?.function?.name
            if (toolsCall[0].id) {
              toolCallId = toolsCall[0].id
            }
            if (typeof arguments === 'string') {
              content += arguments
            }
            if(name) {
              type = 'tool'
              functionName = name
              res.write(`data:{"content": "正在执行：${functionName}"}\n\n`)
            }
          }
        } catch (e) {
          console.error('解析响应失败:', e);
        }
      }
    }
  } catch (error) {
    throw new Error(`流处理错误: ${error.message}`);
  } finally {
    reader.releaseLock();
  }

  if(type === 'tool') {
    // 注意：SSE 里必须是合法 JSON，否则前端可能解析失败而不渲染
    res.write(`data: {"content": "执行完毕：${functionName}"}\n\n`)
  }
  return {
    type,content,functionName,toolCallId
  }
}

// 将内容转义为可以安全放入 SSE 的 JSON 字符串中
function escapeSse(text) {
  const safe = String(text ?? '')
    .replace(/\\/g, '\\\\')  // 转义反斜杠
    .replace(/\n/g, '\\n')   // 转义换行
    .replace(/\r/g, '\\r')   // 转义回车
    .replace(/"/g, '\\"');   // 转义双引号

  return safe;
}

app.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);
});

