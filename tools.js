/*
 * @Author: wangy wangy@jackyun.com
 * @Date: 2026-03-20 09:38:46
 * @LastEditors: wangy wangy@jackyun.com
 * @LastEditTime: 2026-03-20 09:44:41
 * @FilePath: \EXPRESS-LLM\tools.js
 * @Description: 这是默认设置,请设置`customMade`, 打开koroFileHeader查看配置 进行设置: https://github.com/OBKoro1/koro1FileHeader/wiki/%E9%85%8D%E7%BD%AE
 */
const toolsMap = new Map([
    ['writeCode',{
        type: 'function',
        function: {
            name: 'writeCode',
            description: '代码写入到文件中',
            parameters: {
                type: 'object',
                properties: z.object({
                    code: z.string().describe('代码内容'),
                })
            },
        },  
        fun: async({code}) => {
            let result = ''
            try {
                await fs.promises.writeFile(Path2D.join(__dirname, 'code.js'), code)
                result = '代码写入成功'
            }catch(error) {
                result = '代码写入失败'
            }
            return [
                {
                    role: 'tool',
                    content: result,
                    tool_call_id: 'writeCode',
                }
            ]
        }
    }],
])
module.exports = toolsMap;