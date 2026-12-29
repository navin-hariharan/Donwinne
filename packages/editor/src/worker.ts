// The worker behind background.ts: does the jobs that the page asks for, one after the other.

import "./polyfills";
import { Answer, Question, answerTo } from "./jobs";

const answer = (a: Answer) => self.postMessage(a);

self.onmessage = ({ data }: MessageEvent<Question>) => answer(answerTo(data, (progress) => answer({ id: data.id, progress })));
