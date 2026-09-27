# Unmute on real dysarthric speech

36 sentences from 8 speakers with dysarthria in the TORGO database (F01, F03, F04, M01, M02, M03, M04, M05). Each sentence had been recorded once before; that earlier recording is the history. Transcription: Whisper large-v3 run locally (faster-whisper), the model deAPI serves. 2026-09-27.

| | Exactly right | Right in the top 3 | Word error rate |
| --- | --- | --- | --- |
| Whisper alone | 44% | — | 31% |
| Unmute, first time | 47% | 47% | 28% |
| Unmute, said once before | 83% | 86% | 15% |

Instant recall fired on 24 of 36 sentences (67%), and was right 24 of 24 times. Those skip the language model and play from saved audio.

Median time: transcription 14.6 s, Gemini 1.7 s, instant recall 4.0 ms.

## By speaker

| Speaker | Sentences | Whisper alone | Unmute, first time | Unmute, said once before |
| --- | --- | --- | --- | --- |
| F01 | 3 | 0% | 33% | 33% |
| F03 | 8 | 75% | 88% | 100% |
| F04 | 3 | 100% | 67% | 100% |
| M01 | 4 | 25% | 25% | 75% |
| M02 | 2 | 50% | 50% | 100% |
| M03 | 4 | 100% | 100% | 100% |
| M04 | 8 | 0% | 0% | 63% |
| M05 | 4 | 25% | 25% | 100% |

"Exactly right" means the top guess matches the prompt word for word, ignoring case and punctuation. Word error rate is capped at 100% per sentence. TORGO: Rudzicz, Namasivayam & Wolff (2012), Language Resources and Evaluation 46(4).
