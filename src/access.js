export function accessControlEnabled(config) {
  return Boolean(config?.accessControl?.enabled);
}

export function allowedUserIds(config) {
  const ids = config?.accessControl?.allowedUserIds;
  if (!Array.isArray(ids)) return [];
  return ids.map((id) => String(id).trim()).filter(Boolean);
}

export function isAllowedAuthor(config, userId) {
  if (!accessControlEnabled(config)) return true;
  const allowed = new Set(allowedUserIds(config));
  if (!allowed.size) return false;
  return allowed.has(String(userId || ""));
}

export function isAllowedChannelActor(config, userId, botIds = []) {
  if (!accessControlEnabled(config)) return true;
  const id = String(userId || "");
  if (!id) return false;
  if ((botIds || []).map(String).includes(id)) return true;
  return isAllowedAuthor(config, id);
}

export function privateChannelViewerIds(config, ownerId = "") {
  return [...new Set([ownerId, ...allowedUserIds(config)].map((id) => String(id || "").trim()).filter(Boolean))];
}

export function isMessageSyncDiscordName(name) {
  const value = String(name || "").toLowerCase();
  return value.startsWith("chat-") || value.startsWith("historico-");
}

export function filterSyncDiscordChannels(config, channels, botIds = [], excludedIds = []) {
  const excluded = new Set((excludedIds || []).map(String).filter(Boolean));
  const linked = new Set(
    (config.channelLinks || []).flatMap((link) => [String(link.discordId || ""), String(link.discord || "").toLowerCase()]).filter(Boolean),
  );
  return (channels || []).filter((channel) => {
    if (excluded.has(String(channel.id))) return false;
    if (isMessageSyncDiscordName(channel.name)) return false;
    if (!accessControlEnabled(config)) return true;
    if (linked.has(String(channel.id)) || linked.has(String(channel.name || "").toLowerCase())) return true;
    return isAllowedChannelActor(config, channel.createdBy, botIds);
  });
}
