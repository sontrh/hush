// tm2-js-client uses node's Buffer when it signs; give the browser one.
import { Buffer } from "buffer"

globalThis.Buffer ??= Buffer
