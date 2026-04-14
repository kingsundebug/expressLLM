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

function formatWeatherResult(city, data, days) {
    const current = data?.current_condition?.[0] || {}
    const forecast = Array.isArray(data?.weather) ? data.weather.slice(0, days) : []

    const currentLine = [
        `城市：${city}`,
        `当前天气：${current?.lang_zh?.[0]?.value || current?.weatherDesc?.[0]?.value || '未知'}`,
        `温度：${current?.temp_C ?? '-'}°C`,
        `体感：${current?.FeelsLikeC ?? '-'}°C`,
        `风速：${current?.windspeedKmph ?? '-'} km/h`,
        `湿度：${current?.humidity ?? '-'}%`,
    ].join('\n')

    const forecastLines = forecast.map((item) => {
        const hourly = item?.hourly?.[4] || item?.hourly?.[0] || {}
        const desc = hourly?.lang_zh?.[0]?.value || hourly?.weatherDesc?.[0]?.value || '未知'
        return `${item?.date || '未知日期'}：${desc}，最高 ${item?.maxtempC ?? '-'}°C，最低 ${item?.mintempC ?? '-'}°C`
    })

    return [
        currentLine,
        forecastLines.length ? `未来${forecastLines.length}天预报：\n${forecastLines.join('\n')}` : '预报数据暂不可用'
    ].join('\n\n')
}

async function geocodeArea(query) {
    const endpoint = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=zh-CN&q=${encodeURIComponent(query)}`
    const response = await fetch(endpoint, {
        method: 'GET',
        headers: {
            'User-Agent': 'express-llm-weather/1.0',
        }
    })
    if (!response.ok) return null
    const list = await response.json()
    if (!Array.isArray(list) || !list.length) return null
    const top = list[0]
    return {
        lat: top?.lat,
        lon: top?.lon,
        displayName: top?.display_name,
    }
}

function pickLocationLabel(query, geocodedName, nearestArea) {
    // 优先展示用户输入，避免地理服务返回英文音译地名影响可读性
    const candidates = [query, nearestArea, geocodedName].filter(Boolean)
    return candidates[0] || query
}

async function getWeatherData(query, days = 3) {
    const normalizedDays = Math.min(7, Math.max(1, Number(days) || 3))
    let endpoint = `https://wttr.in/${encodeURIComponent(query)}?format=j1&lang=zh-cn`
    let geocodedName = ''
    try {
        const geocoded = await geocodeArea(query)
        if (geocoded?.lat && geocoded?.lon) {
            endpoint = `https://wttr.in/${encodeURIComponent(`${geocoded.lat},${geocoded.lon}`)}?format=j1&lang=zh-cn`
            geocodedName = geocoded.displayName || ''
        }
    } catch {
        // geocode 失败时自动回退到文本查询
    }

    const response = await fetch(endpoint, { method: 'GET' })

    if (!response.ok) {
        throw new Error(`天气服务请求失败（${response.status}）`)
    }

    const data = await response.json()
    const nearest = data?.nearest_area?.[0]?.areaName?.[0]?.value
    const resolvedCity = pickLocationLabel(query, geocodedName, nearest)
    return {
        content: formatWeatherResult(resolvedCity, data, normalizedDays),
    }
}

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
    ['getWeather', {
        type: 'function',
        function: {
            name: 'getWeather',
            description: '根据城市/区县查询当前天气和未来天气预报（如：杭州西湖区、安庆市望江县）',
            parameters: z.object({
                city: z.string().optional().describe('城市名称，例如：北京、杭州、安庆'),
                district: z.string().optional().describe('区县名称，例如：西湖区、望江县'),
                location: z.string().optional().describe('完整地点，例如：杭州西湖区、安庆市望江县'),
                days: z.number().int().min(1).max(7).optional().describe('预报天数，1 到 7，默认 3'),
            }),
        },
        fun: async ({ city, district, location, days }) => {
            let result = ''
            try {
                const normalizedLocation = String(location || '').trim()
                const normalizedCity = String(city || '').trim()
                const normalizedDistrict = String(district || '').trim()
                const query = normalizedLocation || [normalizedCity, normalizedDistrict].filter(Boolean).join(' ')
                if (!query) {
                    result = '请先告诉我你想查询的城市或区县（例如：杭州西湖区、安庆市望江县）。'
                    return [
                        {
                            role: 'tool',
                            content: result,
                        }
                    ]
                }
                const weather = await getWeatherData(query, days)
                result = weather.content
            } catch (error) {
                result = `天气查询失败：${error?.message || '未知错误'}`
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