// Post a plain-text notification to a chat webhook, in the format that webhook expects.
//
// Gary 2026-11-30: storefront notifications move from the Lark "Storefront Chats" group to the
// Discord team server channel #team-storefront. Lark webhooks take {msg_type:'text', content:{text}};
// Discord webhooks take {content} and cap a message at 2000 characters, so long texts are split on
// line breaks. Mentions are disabled on Discord so free text (counter notes, customer names) can
// never ping @everyone or a role.

const DISCORD_RX = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\//i
const DISCORD_MAX = 1900

export function isDiscordWebhook(url) {
  return DISCORD_RX.test(String(url || ''))
}

// Storefront destination: Discord first, then the old Lark storefront group.
// Returns { url, target } or null.
export function storefrontWebhook() {
  if (process.env.DISCORD_WEBHOOK_STOREFRONT) return { url: process.env.DISCORD_WEBHOOK_STOREFRONT, target: 'discord_storefront' }
  if (process.env.LARK_WEBHOOK_STOREFRONT) return { url: process.env.LARK_WEBHOOK_STOREFRONT, target: 'lark_storefront' }
  return null
}

// Gary 2026-12-08: stream count messages also go to each room's Discord team channel
// (#packheads-tiktok1, #rockets-tiktok2, #luckyvaultusteam-ebay1, #slabbiepatty-ebay2, #pokesino-ebay3).
// One env var holds all of them as JSON: DISCORD_WEBHOOKS_STREAM =
//   {"packheads": url, "rocketshq": url, "luckyvaultus": url, "slabbiepatty": url, "pokecasino": url}
// Returns the room's Discord webhook URL, or null (unknown room, env unset or malformed, not a Discord URL).
export function roomDiscordWebhook(roomName) {
  if (!roomName) return null
  let map
  try { map = JSON.parse(process.env.DISCORD_WEBHOOKS_STREAM || '{}') } catch { return null }
  if (!map || typeof map !== 'object') return null
  const n = String(roomName).toLowerCase()
  let key = null
  if (n.includes('rocketshq') || n.includes('rockethq')) key = 'rocketshq'
  else if (n.includes('packheads')) key = 'packheads'
  else if (n.includes('luckyvault')) key = 'luckyvaultus'
  else if (n.includes('slabbiepatty') || n.includes('slabbypatty')) key = 'slabbiepatty'
  else if (n.includes('pokecasino') || n.includes('pokesino') || n.includes('whatnot')) key = 'pokecasino'
  const url = key ? map[key] : null
  return typeof url === 'string' && isDiscordWebhook(url) ? url : null
}

// Gary 2026-12-24: Packheads stream count messages (count, Undo, delete) moved from Lark to Discord.
// Rooms listed here get no Lark copy, neither the main-group brief nor the room group. Lark stays the
// fallback while the room has no Discord webhook, so a count is never dropped.
const COUNT_DISCORD_ONLY = ['packheads']
export function countOnDiscordOnly(roomName) {
  const n = String(roomName || '').toLowerCase()
  return COUNT_DISCORD_ONLY.some(k => n.includes(k)) && !!roomDiscordWebhook(roomName)
}

function splitForDiscord(text) {
  const out = []
  let cur = ''
  for (const line of String(text).split('\n')) {
    // a single line longer than the cap is hard-split
    let rest = line
    while (rest.length > DISCORD_MAX) {
      if (cur) { out.push(cur); cur = '' }
      out.push(rest.slice(0, DISCORD_MAX))
      rest = rest.slice(DISCORD_MAX)
    }
    if (cur && cur.length + 1 + rest.length > DISCORD_MAX) { out.push(cur); cur = '' }
    cur = cur ? cur + '\n' + rest : rest
  }
  if (cur) out.push(cur)
  return out.length ? out : ['(empty)']
}

// Returns { ok, status, body } like a single fetch would; on Discord a multi-part message stops at
// the first failed part and reports it.
export async function postText(url, text) {
  if (isDiscordWebhook(url)) {
    const sep = url.includes('?') ? '&' : '?'
    let last = { ok: true, status: 204, body: '' }
    for (const part of splitForDiscord(text)) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const r = await fetch(url + sep + 'wait=true', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: part, allowed_mentions: { parse: [] } }),
        })
        last = { ok: r.ok, status: r.status, body: await r.text() }
        if (r.status !== 429) break
        // rate limited: wait what Discord asks (capped) and resend the same chunk
        let wait = 1
        try { wait = Number(JSON.parse(last.body).retry_after) || 1 } catch { /* keep 1s */ }
        await new Promise(ok => setTimeout(ok, Math.min(wait, 5) * 1000))
      }
      if (!last.ok) return last
    }
    return last
  }
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ msg_type: 'text', content: { text } }),
  })
  return { ok: r.ok, status: r.status, body: await r.text() }
}

// Post a rich Discord Embed Card when target is a Discord webhook, falling back
// cleanly to plain text on Lark webhooks (or if embed is omitted).
export async function postDiscordEmbed(url, embed, fallbackText) {
  if (isDiscordWebhook(url) && embed && typeof embed === 'object') {
    const sep = url.includes('?') ? '&' : '?'
    let last = { ok: true, status: 204, body: '' }
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(url + sep + 'wait=true', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }),
      })
      last = { ok: r.ok, status: r.status, body: await r.text() }
      if (r.status !== 429) break
      let wait = 1
      try { wait = Number(JSON.parse(last.body).retry_after) || 1 } catch { /* keep 1s */ }
      await new Promise(ok => setTimeout(ok, Math.min(wait, 5) * 1000))
    }
    return last
  }
  return postText(url, fallbackText)
}
