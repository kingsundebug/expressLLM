/*
 * @Author: wangy wangy@jackyun.com
 * @Date: 2026-03-17 15:38:37
 * @LastEditors: wangy wangy@jackyun.com
 * @LastEditTime: 2026-03-17 15:43:42
 * @FilePath: \EXPRESS-LLM\constants.js
 * @Description: 这是默认设置,请设置`customMade`, 打开koroFileHeader查看配置 进行设置: https://github.com/OBKoro1/koro1FileHeader/wiki/%E9%85%8D%E7%BD%AE
 */
const path = require('path');
const filePath = path.join(__dirname, 'docs/index.md');
const dbPath = path.join(__dirname, 'db/faiss');
module.exports = {
  filePath,
  dbPath,
}