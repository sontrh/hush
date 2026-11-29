// Bundle the web client into client/web/dist: index.html and app.js, a static site.
import { build } from "esbuild"
import { copyFileSync, mkdirSync } from "fs"

mkdirSync("client/web/dist", { recursive: true })
await build({
	entryPoints: ["client/web/main.mjs"],
	bundle: true,
	minify: true,
	format: "iife",
	platform: "browser",
	target: "es2022",
	outfile: "client/web/dist/app.js",
	logLevel: "warning",
	alias: { crypto: "./client/web/crypto-shim.mjs" },
	inject: ["client/web/buffer-shim.mjs"],
})
copyFileSync("client/web/index.html", "client/web/dist/index.html")
console.log("built client/web/dist")
