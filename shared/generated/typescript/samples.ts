// Generated from shared/protocol/samples by "npm run generate" in shared/. Do not edit.

import type { AppToServer, ServerToApp } from "./protocol.ts";

export const APP_TO_SERVER_SAMPLES: AppToServer[] = [
  {"id":"msg-0008-sample","type":"action.progress","v":1,"ts":"2026-12-26T09:30:00.000Z","request_id":"msg-0100-sample","done":3,"total":14} satisfies AppToServer,
  {"id":"msg-0007-sample","type":"action.result","v":1,"ts":"2026-12-26T09:30:00.000Z","request_id":"msg-0100-sample","result":{"ok":false,"code":"needs_choice","summary":"Two files match.","data":{"options":[{"name":"report.docx"},{"name":"report-old.docx"}],"count":2},"undo_id":null}} satisfies AppToServer,
  {"id":"msg-0011-sample","type":"approval.answer","v":1,"ts":"2026-12-26T09:30:00.000Z","answer":{"approval_id":"appr-0001","answer":"once","proof":"c2FtcGxlLXByb29mLW5vdC1yZWFs"}} satisfies AppToServer,
  {"id":"msg-0009-sample","type":"approval.open","v":1,"ts":"2026-12-26T09:30:00.000Z","approval":{"approval_id":"appr-0001","request_id":"msg-0100-sample","action":"files.move_rename","tier":"risky","question":"Move 2 invoices from Downloads into Documents\\Invoices?","details":["invoice-1.pdf","invoice-2.pdf"],"may_always_allow":true,"always_allow_covers":"Moving and renaming files. You can change this in Settings.","expires_at":"2026-12-26T09:32:00.000Z"}} satisfies AppToServer,
  {"id":"msg-0010-sample","type":"approval.resolved","v":1,"ts":"2026-12-26T09:30:00.000Z","approval_id":"appr-0001","outcome":"once","answered_on":"phone"} satisfies AppToServer,
  {"id":"msg-0001-sample","type":"hello","v":1,"ts":"2026-12-26T09:30:00.000Z","device_id":"dev-0001","app_version":"0.1.0","platform":"windows","codecs":["pcm16"],"catalogue_version":1,"last_message_id":"msg-0042-sample"} satisfies AppToServer,
  {"id":"msg-0005-sample","type":"interrupt","v":1,"ts":"2026-12-26T09:30:00.000Z","session_id":"0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b","turn":2,"heard_ms":1240} satisfies AppToServer,
  {"id":"msg-0014-sample","type":"pc.status","v":1,"ts":"2026-12-26T09:30:00.000Z","status":{"online":true,"locked":false,"processor_percent":12,"memory_percent":48,"disk_percent":91,"battery":{"percent":76,"charging":false},"foreground_app":"Excel","untrusted_content":false}} satisfies AppToServer,
  {"id":"msg-0016-sample","type":"ping","v":1,"ts":"2026-12-26T09:30:00.000Z"} satisfies AppToServer,
  {"id":"msg-0013-sample","type":"quick.action","v":1,"ts":"2026-12-26T09:30:00.000Z","control":"get_file","path":"C:\\Users\\sample\\Documents\\notes.txt"} satisfies AppToServer,
  {"id":"msg-0006-sample","type":"session.end","v":1,"ts":"2026-12-26T09:30:00.000Z","session_id":"0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b"} satisfies AppToServer,
  {"id":"msg-0002-sample","type":"session.start","v":1,"ts":"2026-12-26T09:30:00.000Z","session_id":"0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b","trigger":"hotkey","codec":"pcm16","push_to_talk":false} satisfies AppToServer,
  {"id":"msg-0003-sample","type":"speech.end","v":1,"ts":"2026-12-26T09:30:00.000Z","session_id":"0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b","turn":1,"silence_ms":600} satisfies AppToServer,
  {"id":"msg-0012-sample","type":"task.control","v":1,"ts":"2026-12-26T09:30:00.000Z","task_id":"task-0001","command":"pause"} satisfies AppToServer,
  {"id":"msg-0004-sample","type":"text.input","v":1,"ts":"2026-12-26T09:30:00.000Z","session_id":"0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b","text":"Kal ke liye reminder laga do, शाम 5 बजे."} satisfies AppToServer,
  {"id":"msg-0015-sample","type":"transfer.offer","v":1,"ts":"2026-12-26T09:30:00.000Z","transfer":{"transfer_id":"tran-0001","kind":"screenshot","size_bytes":482133,"expires_at":"2026-12-27T09:30:00.000Z"}} satisfies AppToServer,
  {"id":"msg-0045-sample","type":"turn.heard","v":1,"ts":"2026-12-26T09:30:00.000Z","session_id":"0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b","turn":1,"first_sound_ms":940,"answer_ms":2870,"heard_ms":3120} satisfies AppToServer,
];

export const SERVER_TO_APP_SAMPLES: ServerToApp[] = [
  {"id":"msg-0021-sample","type":"action.request","v":1,"ts":"2026-12-26T09:30:00.000Z","action":"system.volume","parameters":{"level":30},"source":"voice","untrusted_content":false} satisfies ServerToApp,
  {"id":"msg-0026-sample","type":"answer.panel","v":1,"ts":"2026-12-26T09:30:00.000Z","session_id":"0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b","text":"It is 24 degrees and clear.","sources":[{"title":"Sample weather","url":"https://example.com/weather"}],"suggestions":[{"label":"Remind me to take a jacket","say":"Remind me to take a jacket"}]} satisfies ServerToApp,
  {"id":"msg-0024-sample","type":"approval.answer","v":1,"ts":"2026-12-26T09:30:00.000Z","answer":{"approval_id":"appr-0001","answer":"once","proof":"c2FtcGxlLXByb29mLW5vdC1yZWFs"}} satisfies ServerToApp,
  {"id":"msg-0022-sample","type":"approval.request","v":1,"ts":"2026-12-26T09:30:00.000Z","approval":{"approval_id":"appr-0001","request_id":"msg-0100-sample","action":"files.move_rename","tier":"risky","question":"Move 2 invoices from Downloads into Documents\\Invoices?","details":["invoice-1.pdf","invoice-2.pdf"],"may_always_allow":true,"always_allow_covers":"Moving and renaming files. You can change this in Settings.","expires_at":"2026-12-26T09:32:00.000Z"}} satisfies ServerToApp,
  {"id":"msg-0023-sample","type":"approval.resolved","v":1,"ts":"2026-12-26T09:30:00.000Z","approval_id":"appr-0001","outcome":"once","answered_on":"phone"} satisfies ServerToApp,
  {"id":"msg-0019-sample","type":"caption","v":1,"ts":"2026-12-26T09:30:00.000Z","session_id":"0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b","turn":1,"who":"assistant","text":"Reminder set for five.","final":true} satisfies ServerToApp,
  {"id":"msg-0032-sample","type":"error","v":1,"ts":"2026-12-26T09:30:00.000Z","code":"not_allowed","message":"This device was signed out. Sign in again.","about":"msg-0001-sample"} satisfies ServerToApp,
  {"id":"msg-0028-sample","type":"notice","v":1,"ts":"2026-12-26T09:30:00.000Z","kind":"moved_to_phone","text":"The conversation goes on, on your phone."} satisfies ServerToApp,
  {"id":"msg-0030-sample","type":"pc.status","v":1,"ts":"2026-12-26T09:30:00.000Z","status":{"online":false,"locked":false,"untrusted_content":false}} satisfies ServerToApp,
  {"id":"msg-0033-sample","type":"pong","v":1,"ts":"2026-12-26T09:30:00.000Z","about":"msg-0016-sample"} satisfies ServerToApp,
  {"id":"msg-0029-sample","type":"reminder.fire","v":1,"ts":"2026-12-26T09:30:00.000Z","reminder_id":"rem-0001","kind":"reminder","text":"Call the bank.","due_at":"2026-12-26T10:30:00.000Z"} satisfies ServerToApp,
  {"id":"msg-0018-sample","type":"session.ready","v":1,"ts":"2026-12-26T09:30:00.000Z","session_id":"0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b","backup_voice":false,"speech_rate":24000} satisfies ServerToApp,
  {"id":"msg-0020-sample","type":"state","v":1,"ts":"2026-12-26T09:30:00.000Z","session_id":"0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b","turn":1,"state":"speaking"} satisfies ServerToApp,
  {"id":"msg-0025-sample","type":"task.update","v":1,"ts":"2026-12-26T09:30:00.000Z","task_id":"task-0001","title":"File the invoices","steps":[{"number":1,"label":"Finding the invoices","state":"done"},{"number":2,"label":"Moving them","state":"needs_approval"}],"current_step":2,"state":"needs_approval"} satisfies ServerToApp,
  {"id":"msg-0031-sample","type":"transfer.ready","v":1,"ts":"2026-12-26T09:30:00.000Z","transfer":{"transfer_id":"tran-0001","kind":"screenshot","size_bytes":482133,"expires_at":"2026-12-27T09:30:00.000Z"}} satisfies ServerToApp,
  {"id":"msg-0027-sample","type":"usage","v":1,"ts":"2026-12-26T09:30:00.000Z","usage":{"voice_seconds_left_today":540,"top_up_seconds_left":0,"typed_messages_left_today":14}} satisfies ServerToApp,
  {"id":"msg-0017-sample","type":"welcome","v":1,"ts":"2026-12-26T09:30:00.000Z","user":{"id":"user-0001","email":"someone@example.com","name":"Asha","address":"ma'am","character":"vesper"},"settings":{"character":"vesper","address":"ma'am","name":"Asha","humour":"light","hindi_script":"roman","time_zone":"Asia/Kolkata","city":"Pune","greeting":"spoken"},"plan":{"id":"trial","name":"Trial","ends_at":"2027-01-02T09:30:00.000Z","limits":{"voice_minutes_a_day":10,"typed_messages_a_day":15,"live_answers_a_day":1,"complex_tasks_a_day":1,"hard_tasks_a_month":0}},"usage":{"voice_seconds_left_today":540,"top_up_seconds_left":0,"typed_messages_left_today":14},"listening":{"silence_ms":600,"follow_up_ms":8000},"features":{"typed_chat":false},"min_app_version":"0.1.0","resumed":false} satisfies ServerToApp,
];
