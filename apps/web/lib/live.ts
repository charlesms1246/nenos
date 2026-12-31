"use client";
import { useSyncExternalStore } from "react";

const never = () => () => {};
/** False until the page's code runs. A tap before that would be lost without a word, so buttons wait for it. */
export const useLive = () => useSyncExternalStore(never, () => true, () => false);
