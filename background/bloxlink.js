/* RBLX Detective OSINT - background/bloxlink.js
   Consulta Bloxlink con su API v4 publica (endpoints oficiales):
     GET https://api.blox.link/v4/public/guilds/:serverID/roblox-to-discord/:robloxID
     GET https://api.blox.link/v4/public/guilds/:serverID/discord-to-roblox/:discordID
   El moderador configura en el popup los IDs de guild donde su comunidad usa
   Bloxlink; la extension consulta cada guild y guarda el resultado en cache. */

const Bloxlink = {
  async guildIds() {
    const cfg = await Lists.cfg();
    return (cfg.guildIds || []).filter(Boolean);
  },

  /* Devuelve [{guildId, ok, linked, discordUsers?, status?}] por cada guild configurado */
  async lookupRoblox(robloxId) {
    const cacheKey = 'blox_' + robloxId;
    const hit = await Cache.get(cacheKey);
    if (hit) return hit;

    const guilds = await this.guildIds();
    const results = [];
    for (const guild of guilds) {
      const url = RDO.BLOXLINK_ROBLOX_TO_DISCORD
        .replace('{guild}', encodeURIComponent(guild))
        .replace('{robloxId}', encodeURIComponent(robloxId));
      try {
        const res = await Queue.enqueue('api.blox.link', () =>
          fetch(url, { credentials: 'omit' })
        );
        if (!res.ok) {
          results.push({ guildId: guild, ok: false, status: res.status });
          continue;
        }
        const data = await res.json();
        const users = Array.isArray(data.discordUsers) ? data.discordUsers
          : (Array.isArray(data.users) ? data.users : []);
        results.push({ guildId: guild, ok: true, linked: users.length > 0, discordUsers: users });
      } catch (e) {
        results.push({ guildId: guild, ok: false, status: String((e && e.message) || e) });
      }
    }

    await Cache.set(cacheKey, results, RDO.CACHE_TTL_MS.bloxlink);
    return results;
  },

  /* Direccion inversa: dado un Discord ID (p.ej. desde una nota), resolver su Roblox */
  async lookupDiscord(guildId, discordId) {
    const url = RDO.BLOXLINK_DISCORD_TO_ROBLOX
      .replace('{guild}', encodeURIComponent(guildId))
      .replace('{discordId}', encodeURIComponent(discordId));
    const res = await Queue.enqueue('api.blox.link', () => fetch(url, { credentials: 'omit' }));
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json();
    return { ok: true, robloxId: data.robloxId || data.robloxIDs || null, raw: data };
  }
};
