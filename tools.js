/*
 * @Author: wangy wangy@jackyun.com
 * @Date: 2026-03-20 09:38:46
 * @LastEditors: wangy wangy@jackyun.com
 * @LastEditTime: 2026-03-20 14:32:23
 * @FilePath: \EXPRESS-LLM\tools.js
 * @Description: 这是默认设置,请设置`customMade`, 打开koroFileHeader查看配置 进行设置: https://github.com/OBKoro1/koro1FileHeader/wiki/%E9%85%8D%E7%BD%AE
 */
const { z } = require('zod/v4');
const fs = require('node:fs/promises')
const path = require('node:path')
const toolsMap = new Map([
    ['writeCode',{
        type: 'function',
        function: {
            name: 'writeCode',
            description: '代码写入到文件中',
            parameters: z.object({
                code: z.string().describe('代码内容'),
              }),
        },  
        fun: async({code}) => {
            let result = ''
            try {
                await fs.writeFile(path.join(__dirname, 'code.js'), code)
                result = '代码写入成功'
            }catch(error) {
                result = '代码写入失败'
            }
            return [
                {
                    role: 'tool',
                    content: result,
                }
            ]
        }
    }],
])
module.exports = toolsMap;