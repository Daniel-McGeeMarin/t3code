import { sha256 } from "@noble/hashes/sha2";
import * as Hex from "effect/encoding/Hex";

const encoder = new TextEncoder();
export const sha256Hex = (value: string): string => Hex.encode(sha256(encoder.encode(value)));
