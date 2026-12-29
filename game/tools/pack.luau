-- Turns Lanterndrift.rbxlx into Roblox's binary format, the one its upload service accepts.
-- Run by publish.mjs with Lune (lune-org.github.io), which is lune.exe in this folder.
local fs = require("@lune/fs")
local process = require("@lune/process")
local roblox = require("@lune/roblox")
local place = roblox.deserializePlace(fs.readFile(process.args[1]))
fs.writeFile(process.args[2], roblox.serializePlace(place))
