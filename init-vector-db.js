/*
 * @Author: wangy wangy@jackyun.com
 * @Date: 2026-03-17 15:49:29
 * @LastEditors: wangy wangy@jackyun.com
 * @LastEditTime: 2026-03-20 09:38:25
 * @FilePath: \EXPRESS-LLM\init-vector-db.js
 * @Description: 这是默认设置,请设置`customMade`, 打开koroFileHeader查看配置 进行设置: https://github.com/OBKoro1/koro1FileHeader/wiki/%E9%85%8D%E7%BD%AE
 */
/*
 * @Author: wangy wangy@jackyun.com
 * @Date: 2026-03-17 15:49:29
 * @LastEditors: wangy wangy@jackyun.com
 * @LastEditTime: 2026-03-19 16:45:11
 * @FilePath: \EXPRESS-LLM\init-vector-db.js
 * @Description: 这是默认设置,请设置`customMade`, 打开koroFileHeader查看配置 进行设置: https://github.com/OBKoro1/koro1FileHeader/wiki/%E9%85%8D%E7%BD%AE
 */
require('dotenv/config')
const { AlibabaTongyiEmbeddings } = require('@langchain/community/embeddings/alibaba_tongyi')
const fs = require('node:fs/promises')
const path = require('node:path')
const { Document } = require('@langchain/core/documents')
const { RecursiveCharacterTextSplitter } = require('@langchain/textsplitters')
const {FaissStore} = require('@langchain/community/vectorstores/faiss')
const cheerio = require('cheerio')
const pdfParse = require('pdf-parse')

const { dbPath } = require('./constants')
const docsDir = path.join(__dirname, 'docs')
const allowedExts = new Set(['.txt', '.md', '.html', '.htm', '.pdf'])

async function listFilesRecursive(dir) {
    let entries
    try {
        entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
        return []
    }

    const out = []
    for (const ent of entries) {
        const full = path.join(dir, ent.name)
        if (ent.isDirectory()) {
            out.push(...await listFilesRecursive(full))
        } else if (ent.isFile()) {
            out.push(full)
        }
    }
    return out
}

async function fileToText(file) {
    const ext = path.extname(file).toLowerCase()
    if (ext === '.pdf') {
        const buf = await fs.readFile(file)
        const parsed = await pdfParse(buf)
        return parsed?.text || ''
    }

    const raw = await fs.readFile(file, 'utf8')
    if (ext === '.html' || ext === '.htm') {
        const $ = cheerio.load(raw)
        // 尽量把“可见文本”抽出来；去掉脚本/样式
        $('script,style,noscript').remove()
        return $('body').text() || $.text() || ''
    }

    // .txt / .md：直接当纯文本
    return raw
}

const run = async () => {
    // 递归扫描 docs/ 目录，支持 txt / md / html / pdf
    const allFiles = await listFilesRecursive(docsDir)
    const files = allFiles.filter((f) => allowedExts.has(path.extname(f).toLowerCase()))

    if (!files.length) {
        console.warn(`[init-vector-db] no supported files found under: ${docsDir}`)
        return
    }

    // 避免每次服务启动都重复初始化：db 已存在就跳过
    const forceReindex = String(process.env.FORCE_REINDEX || '').toLowerCase() === '1' ||
        String(process.env.FORCE_REINDEX || '').toLowerCase() === 'true'

    try {
        await fs.access(dbPath)
        if (!forceReindex) {
            console.log(`[init-vector-db] db already exists, skip: ${dbPath}`)
            return
        }
        await fs.rm(dbPath, { recursive: true, force: true })
        console.log(`[init-vector-db] FORCE_REINDEX enabled, removed: ${dbPath}`)
    } catch {
        // db 不存在则继续初始化
    }

    const docs = []
    for (const file of files) {
        try {
            const text = await fileToText(file)
            const cleaned = String(text || '').trim()
            if (!cleaned) continue
            docs.push(new Document({ pageContent: cleaned, metadata: { source: file } }))
        } catch (e) {
            console.warn(`[init-vector-db] skip unreadable file: ${file} (${e?.message || e})`)
        }
    }

    if (!docs.length) {
        console.warn(`[init-vector-db] no text extracted from docs under: ${docsDir}`)
        return
    }
    console.log('docs',docs);
    
    // 创建一个分割器将文档进行分割
    const splitter = new RecursiveCharacterTextSplitter()
    const splitDocs = await splitter.splitDocuments(docs)   
    // 创建 Embedding 模型 
    const embeddings = new AlibabaTongyiEmbeddings({
        modelName: process.env.EMBEDDING_MODEL,
        apiKey: process.env.ARK_API_KEY,
        batchSize: 10,
    })
    // 批量处理数据并存入向量数据库中
    const batchSize = 10
    for (let i = 0; i < splitDocs.length; i += batchSize) {
        const batch = splitDocs.slice(i, i + batchSize)
        try {
            const vectorStore = await FaissStore.fromDocuments(batch, embeddings) // 加载向量数据库
            await vectorStore.save(dbPath)
        } catch (e) {
            const msg = e?.message || String(e)
            if (msg.includes('404') || (msg.toLowerCase().includes('model') && msg.toLowerCase().includes('not'))) {
                console.error(
                    `[init-vector-db] embedding model not found or no access: ${process.env.EMBEDDING_MODEL}\n` +
                    `- 请到阿里云 DashScope 控制台确认“嵌入/Embedding”的模型名，并更新 .env 的 EMBEDDING_MODEL。\n` +
                    `- 当前 baseURL: ${process.env.API_BASE_URL}`
                )
                return
            }
            throw e
        }
    }

    console.log(`[init-vector-db] indexed ${docs.length} files, ${splitDocs.length} chunks -> ${dbPath}`)
}
run().catch((e) => {
    console.error('[init-vector-db] failed:', e?.message || e)
})
