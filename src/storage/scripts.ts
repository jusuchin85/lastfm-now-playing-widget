export const redisScripts = {
  release: `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call("DEL", KEYS[1])
`,
  publish: `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
local time = redis.call("TIME")
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if tonumber(ARGV[3]) <= now then return -1 end
redis.call("SET", KEYS[2], ARGV[2])
redis.call("PEXPIREAT", KEYS[2], ARGV[3])
return 1
`,
  discard: `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
redis.call("DEL", KEYS[2])
return 1
`,
  consumeWindow: `
if ARGV[5] ~= "" and redis.call("GET", KEYS[2]) ~= ARGV[5] then return {-1, 0} end
local cooldown = 0
for index = 3, #KEYS do
  local remaining = redis.call("PTTL", KEYS[index])
  if remaining == -1 then return redis.error_reply("Cooldown has no expiry") end
  cooldown = math.max(cooldown, remaining)
end
if cooldown > 0 then return {0, cooldown} end
local time = redis.call("TIME")
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local window = tonumber(ARGV[2])
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", now - window)
if redis.call("ZSCORE", KEYS[1], ARGV[4]) then
  return redis.error_reply("Budget request ID reused")
end
if redis.call("ZCARD", KEYS[1]) >= tonumber(ARGV[1]) then
  local oldest = redis.call("ZRANGE", KEYS[1], 0, 0, "WITHSCORES")
  return {0, math.max(1, tonumber(oldest[2]) + window - now)}
end
redis.call("ZADD", KEYS[1], "NX", now, ARGV[4])
redis.call("PEXPIRE", KEYS[1], ARGV[3])
return {1, 0}
`,
  getCooldown: `
local remaining = redis.call("PTTL", KEYS[1])
if remaining == -1 then return redis.error_reply("Cooldown has no expiry") end
return math.max(0, remaining)
`,
  setCooldown: `
local current = redis.call("PTTL", KEYS[1])
if current == -1 then return redis.error_reply("Cooldown has no expiry") end
local duration = math.max(current, tonumber(ARGV[1]))
redis.call("SET", KEYS[1], "1", "PX", duration)
return 1
`,
} as const;
