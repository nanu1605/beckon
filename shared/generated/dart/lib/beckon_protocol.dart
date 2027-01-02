// Generated from shared/protocol by "npm run generate" in shared/. Do not edit.

import 'dart:typed_data';

/// What the app runs on.
enum Platform {
  windows('windows'),
  android('android'),
  ios('ios'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const Platform(this.wire);

  final String wire;

  static Platform fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// How sound is packed. pcm16 is plain sound with 16 bits, mono, in pieces of 20 ms. The user is sent with 16 kHz, and session.ready names the rate of the assistant.
enum Codec {
  pcm16('pcm16'),
  opus('opus'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const Codec(this.wire);

  final String wire;

  static Codec fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// Who the assistant is.
enum Character {
  sterling('sterling'),
  vesper('vesper'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const Character(this.wire);

  final String wire;

  static Character fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// What the orb shows.
enum OrbState {
  idle('idle'),
  listening('listening'),
  working('working'),
  speaking('speaking'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const OrbState(this.wire);

  final String wire;

  static OrbState fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// How careful an action has to be (10.4).
enum Tier {
  everyday('everyday'),
  risky('risky'),
  dangerous('dangerous'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const Tier(this.wire);

  final String wire;

  static Tier fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// How an action ended (10.1).
enum ResultCode {
  done('done'),
  notFound('not_found'),
  needsChoice('needs_choice'),
  waitingForUser('waiting_for_user'),
  cancelled('cancelled'),
  denied('denied'),
  needsAdmin('needs_admin'),
  notSupported('not_supported'),
  outOfScope('out_of_scope'),
  offline('offline'),
  timeout('timeout'),
  failed('failed'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const ResultCode(this.wire);

  final String wire;

  static ResultCode fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// Where a request came from. "app" is something that the user has clicked in the app itself.
enum Source {
  voice('voice'),
  typed('typed'),
  phone('phone'),
  routine('routine'),
  task('task'),
  app('app'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const Source(this.wire);

  final String wire;

  static Source fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// What an action did (10.1). ok is true only for the code done.
final class ActionResult {
  const ActionResult({required this.ok, required this.code, required this.summary, required this.data, required this.undoId});

  factory ActionResult.fromJson(Map<String, Object?> json) => ActionResult(
        ok: json['ok'] as bool,
        code: ResultCode.fromWire(json['code'] as String),
        summary: json['summary'] as String,
        data: json['data'] as Map<String, Object?>,
        undoId: json['undo_id'] == null ? null : json['undo_id'] as String,
      );

  /// True only if it is done.
  final bool ok;
  final ResultCode code;
  /// One plain sentence for the model.
  final String summary;
  /// What the action found, such as the options to choose from.
  final Map<String, Object?> data;
  /// Set if the action can be undone.
  final String? undoId;

  Map<String, Object?> toJson() => {
        'ok': ok,
        'code': code.wire,
        'summary': summary,
        'data': data,
        'undo_id': undoId,
      };
}

/// What the user is asked to approve (10.4).
final class ApprovalQuestion {
  const ApprovalQuestion({required this.approvalId, required this.requestId, required this.action, required this.tier, required this.question, required this.details, required this.mayAlwaysAllow, this.alwaysAllowCovers, required this.expiresAt});

  factory ApprovalQuestion.fromJson(Map<String, Object?> json) => ApprovalQuestion(
        approvalId: json['approval_id'] as String,
        requestId: json['request_id'] as String,
        action: json['action'] as String,
        tier: Tier.fromWire(json['tier'] as String),
        question: json['question'] as String,
        details: [for (final e in json['details'] as List<Object?>) e as String],
        mayAlwaysAllow: json['may_always_allow'] as bool,
        alwaysAllowCovers: json['always_allow_covers'] == null ? null : json['always_allow_covers'] as String,
        expiresAt: json['expires_at'] as String,
      );

  final String approvalId;
  final String requestId;
  final String action;
  final Tier tier;
  /// One line in plain words, such as "Move 6 invoices from Downloads into Documents\Invoices?"
  final String question;
  /// The full list behind the question.
  final List<String> details;
  /// Whether "Always allow" may be offered.
  final bool mayAlwaysAllow;
  /// What "Always allow" would cover, in one line.
  final String? alwaysAllowCovers;
  final String expiresAt;

  Map<String, Object?> toJson() => {
        'approval_id': approvalId,
        'request_id': requestId,
        'action': action,
        'tier': tier.wire,
        'question': question,
        'details': details,
        'may_always_allow': mayAlwaysAllow,
        if (alwaysAllowCovers != null) 'always_allow_covers': alwaysAllowCovers,
        'expires_at': expiresAt,
      };
}

/// How a question about an approval ended.
enum ApprovalOutcome {
  once('once'),
  always('always'),
  cancelled('cancelled'),
  timedOut('timed_out'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const ApprovalOutcome(this.wire);

  final String wire;

  static ApprovalOutcome fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// What the user chose.
enum ApprovalAnswerAnswer {
  once('once'),
  always('always'),
  cancel('cancel'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const ApprovalAnswerAnswer(this.wire);

  final String wire;

  static ApprovalAnswerAnswer fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// The answer that the user gave on the phone. The proof shows the PC that it really came from the paired phone.
final class ApprovalAnswer {
  const ApprovalAnswer({required this.approvalId, required this.answer, required this.proof});

  factory ApprovalAnswer.fromJson(Map<String, Object?> json) => ApprovalAnswer(
        approvalId: json['approval_id'] as String,
        answer: ApprovalAnswerAnswer.fromWire(json['answer'] as String),
        proof: json['proof'] as String,
      );

  final String approvalId;
  /// What the user chose.
  final ApprovalAnswerAnswer answer;
  /// Made with the secret of the pairing, which the server does not know.
  final String proof;

  Map<String, Object?> toJson() => {
        'approval_id': approvalId,
        'answer': answer.wire,
        'proof': proof,
      };
}

/// Only on PCs with a battery.
final class Battery {
  const Battery({required this.percent, required this.charging});

  factory Battery.fromJson(Map<String, Object?> json) => Battery(
        percent: json['percent'] as int,
        charging: json['charging'] as bool,
      );

  /// How full it is.
  final int percent;
  /// Whether it is being charged.
  final bool charging;

  Map<String, Object?> toJson() => {
        'percent': percent,
        'charging': charging,
      };
}

/// How the PC is doing.
final class PcStatus {
  const PcStatus({required this.online, required this.locked, this.processorPercent, this.memoryPercent, this.diskPercent, this.battery, this.foregroundApp, required this.untrustedContent});

  factory PcStatus.fromJson(Map<String, Object?> json) => PcStatus(
        online: json['online'] as bool,
        locked: json['locked'] as bool,
        processorPercent: json['processor_percent'] == null ? null : json['processor_percent'] as int,
        memoryPercent: json['memory_percent'] == null ? null : json['memory_percent'] as int,
        diskPercent: json['disk_percent'] == null ? null : json['disk_percent'] as int,
        battery: json['battery'] == null ? null : Battery.fromJson(json['battery'] as Map<String, Object?>),
        foregroundApp: json['foreground_app'] == null ? null : json['foreground_app'] as String,
        untrustedContent: json['untrusted_content'] as bool,
      );

  /// Whether the PC is connected.
  final bool online;
  /// Whether Windows is locked.
  final bool locked;
  /// How busy the processor is.
  final int? processorPercent;
  /// How full the memory is.
  final int? memoryPercent;
  /// How full the drive with Windows is.
  final int? diskPercent;
  final Battery? battery;
  /// Name of the app in front. Sent only when a conversation starts on the PC, never to the phone.
  final String? foregroundApp;
  /// Whether text from a file, the screen or the clipboard is in play (10.4).
  final bool untrustedContent;

  Map<String, Object?> toJson() => {
        'online': online,
        'locked': locked,
        if (processorPercent != null) 'processor_percent': processorPercent,
        if (memoryPercent != null) 'memory_percent': memoryPercent,
        if (diskPercent != null) 'disk_percent': diskPercent,
        if (battery != null) 'battery': battery!.toJson(),
        if (foregroundApp != null) 'foreground_app': foregroundApp,
        'untrusted_content': untrustedContent,
      };
}

/// What the plan allows. The numbers are settings on the server.
final class Limits {
  const Limits({required this.voiceMinutesADay, required this.typedMessagesADay, required this.liveAnswersADay, required this.complexTasksADay, required this.hardTasksAMonth});

  factory Limits.fromJson(Map<String, Object?> json) => Limits(
        voiceMinutesADay: json['voice_minutes_a_day'] as int,
        typedMessagesADay: json['typed_messages_a_day'] as int,
        liveAnswersADay: json['live_answers_a_day'] as int,
        complexTasksADay: json['complex_tasks_a_day'] as int,
        hardTasksAMonth: json['hard_tasks_a_month'] as int,
      );

  /// Voice minutes a day.
  final int voiceMinutesADay;
  /// Typed messages a day.
  final int typedMessagesADay;
  /// Answers from the web a day.
  final int liveAnswersADay;
  /// Complex tasks a day.
  final int complexTasksADay;
  /// Hard tasks a month.
  final int hardTasksAMonth;

  Map<String, Object?> toJson() => {
        'voice_minutes_a_day': voiceMinutesADay,
        'typed_messages_a_day': typedMessagesADay,
        'live_answers_a_day': liveAnswersADay,
        'complex_tasks_a_day': complexTasksADay,
        'hard_tasks_a_month': hardTasksAMonth,
      };
}

/// Which plan it is. none means that the trial or the plan has ended.
enum PlanId {
  trial('trial'),
  standard('standard'),
  premium('premium'),
  none('none'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const PlanId(this.wire);

  final String wire;

  static PlanId fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// The plan of the account.
final class Plan {
  const Plan({required this.id, required this.name_, this.endsAt, required this.limits});

  factory Plan.fromJson(Map<String, Object?> json) => Plan(
        id: PlanId.fromWire(json['id'] as String),
        name_: json['name'] as String,
        endsAt: json['ends_at'] == null ? null : json['ends_at'] as String,
        limits: Limits.fromJson(json['limits'] as Map<String, Object?>),
      );

  /// Which plan it is. none means that the trial or the plan has ended.
  final PlanId id;
  /// The name to show, such as "Trial".
  final String name_;
  final String? endsAt;
  final Limits limits;

  Map<String, Object?> toJson() => {
        'id': id.wire,
        'name': name_,
        if (endsAt != null) 'ends_at': endsAt,
        'limits': limits.toJson(),
      };
}

/// Who is signed in.
final class User {
  const User({required this.id, required this.email, this.name_, required this.address, required this.character});

  factory User.fromJson(Map<String, Object?> json) => User(
        id: json['id'] as String,
        email: json['email'] as String,
        name_: json['name'] == null ? null : json['name'] as String,
        address: json['address'] as String,
        character: Character.fromWire(json['character'] as String),
      );

  final String id;
  /// The address of the account.
  final String email;
  /// First name, if known.
  final String? name_;
  /// How the assistant addresses the user, such as "sir". Empty means not at all.
  final String address;
  final Character character;

  Map<String, Object?> toJson() => {
        'id': id,
        'email': email,
        if (name_ != null) 'name': name_,
        'address': address,
        'character': character.wire,
      };
}

/// What is left of the allowance.
final class Usage {
  const Usage({required this.voiceSecondsLeftToday, required this.topUpSecondsLeft, required this.typedMessagesLeftToday});

  factory Usage.fromJson(Map<String, Object?> json) => Usage(
        voiceSecondsLeftToday: json['voice_seconds_left_today'] as int,
        topUpSecondsLeft: json['top_up_seconds_left'] as int,
        typedMessagesLeftToday: json['typed_messages_left_today'] as int,
      );

  /// Seconds of voice left today.
  final int voiceSecondsLeftToday;
  /// Seconds left from top-ups.
  final int topUpSecondsLeft;
  /// Typed messages left today.
  final int typedMessagesLeftToday;

  Map<String, Object?> toJson() => {
        'voice_seconds_left_today': voiceSecondsLeftToday,
        'top_up_seconds_left': topUpSecondsLeft,
        'typed_messages_left_today': typedMessagesLeftToday,
      };
}

/// How far the step is.
enum TaskStepState {
  waiting('waiting'),
  running('running'),
  needsApproval('needs_approval'),
  done('done'),
  skipped('skipped'),
  failed('failed'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const TaskStepState(this.wire);

  final String wire;

  static TaskStepState fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// One step of a task.
final class TaskStep {
  const TaskStep({required this.number, required this.label, required this.state});

  factory TaskStep.fromJson(Map<String, Object?> json) => TaskStep(
        number: json['number'] as int,
        label: json['label'] as String,
        state: TaskStepState.fromWire(json['state'] as String),
      );

  /// Counted from 1.
  final int number;
  /// What the step does.
  final String label;
  /// How far the step is.
  final TaskStepState state;

  Map<String, Object?> toJson() => {
        'number': number,
        'label': label,
        'state': state.wire,
      };
}

/// Something that a task has made.
final class Created {
  const Created({required this.ref, required this.name_, required this.isFolder});

  factory Created.fromJson(Map<String, Object?> json) => Created(
        ref: json['ref'] as String,
        name_: json['name'] as String,
        isFolder: json['is_folder'] as bool,
      );

  /// The short name that the PC has given it.
  final String ref;
  /// Its name.
  final String name_;
  /// Whether it is a folder.
  final bool isFolder;

  Map<String, Object?> toJson() => {
        'ref': ref,
        'name': name_,
        'is_folder': isFolder,
      };
}

/// Where an answer comes from.
final class WebSource {
  const WebSource({required this.title, required this.url});

  factory WebSource.fromJson(Map<String, Object?> json) => WebSource(
        title: json['title'] as String,
        url: json['url'] as String,
      );

  /// Name of the page.
  final String title;
  /// Its address.
  final String url;

  Map<String, Object?> toJson() => {
        'title': title,
        'url': url,
      };
}

/// A button under an answer. It may only offer what the launch actions can do.
final class Suggestion {
  const Suggestion({required this.label, required this.say});

  factory Suggestion.fromJson(Map<String, Object?> json) => Suggestion(
        label: json['label'] as String,
        say: json['say'] as String,
      );

  /// Text of the button.
  final String label;
  /// What the app sends as if the user had typed it.
  final String say;

  Map<String, Object?> toJson() => {
        'label': label,
        'say': say,
      };
}

/// What it is.
enum TransferKind {
  screenshot('screenshot'),
  file('file'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const TransferKind(this.wire);

  final String wire;

  static TransferKind fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// A screenshot or a file on its way from the PC to the phone, encrypted with the secret of the pairing.
final class Transfer {
  const Transfer({required this.transferId, required this.kind, required this.sizeBytes, required this.expiresAt});

  factory Transfer.fromJson(Map<String, Object?> json) => Transfer(
        transferId: json['transfer_id'] as String,
        kind: TransferKind.fromWire(json['kind'] as String),
        sizeBytes: json['size_bytes'] as int,
        expiresAt: json['expires_at'] as String,
      );

  final String transferId;
  /// What it is.
  final TransferKind kind;
  /// Size of the encrypted data.
  final int sizeBytes;
  final String expiresAt;

  Map<String, Object?> toJson() => {
        'transfer_id': transferId,
        'kind': kind.wire,
        'size_bytes': sizeBytes,
        'expires_at': expiresAt,
      };
}

/// How the PC is doing. The PC sends it every now and then, and the server passes it on to the phone.
final class PcStatusMessage implements AppToServer, ServerToApp {
  const PcStatusMessage({required this.id, required this.v, required this.ts, required this.status});

  factory PcStatusMessage.fromJson(Map<String, Object?> json) => PcStatusMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        status: PcStatus.fromJson(json['status'] as Map<String, Object?>),
      );

  final String id;
  final int v;
  final String ts;
  final PcStatus status;

  @override
  Map<String, Object?> toJson() => {
        'type': 'pc.status',
        'id': id,
        'v': v,
        'ts': ts,
        'status': status.toJson(),
      };
}

/// Which device answered.
enum ApprovalResolvedAnsweredOn {
  pc('pc'),
  phone('phone'),
  nobody('nobody'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const ApprovalResolvedAnsweredOn(this.wire);

  final String wire;

  static ApprovalResolvedAnsweredOn fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// A question about an approval is settled. The PC says so, and the card on the phone closes.
final class ApprovalResolvedMessage implements AppToServer, ServerToApp {
  const ApprovalResolvedMessage({required this.id, required this.v, required this.ts, required this.approvalId, required this.outcome, required this.answeredOn});

  factory ApprovalResolvedMessage.fromJson(Map<String, Object?> json) => ApprovalResolvedMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        approvalId: json['approval_id'] as String,
        outcome: ApprovalOutcome.fromWire(json['outcome'] as String),
        answeredOn: ApprovalResolvedAnsweredOn.fromWire(json['answered_on'] as String),
      );

  final String id;
  final int v;
  final String ts;
  final String approvalId;
  final ApprovalOutcome outcome;
  /// Which device answered.
  final ApprovalResolvedAnsweredOn answeredOn;

  @override
  Map<String, Object?> toJson() => {
        'type': 'approval.resolved',
        'id': id,
        'v': v,
        'ts': ts,
        'approval_id': approvalId,
        'outcome': outcome.wire,
        'answered_on': answeredOn.wire,
      };
}

/// The answer that the user gave on the phone. The server passes it on to the PC, which checks the proof.
final class ApprovalAnswerMessage implements AppToServer, ServerToApp {
  const ApprovalAnswerMessage({required this.id, required this.v, required this.ts, required this.answer});

  factory ApprovalAnswerMessage.fromJson(Map<String, Object?> json) => ApprovalAnswerMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        answer: ApprovalAnswer.fromJson(json['answer'] as Map<String, Object?>),
      );

  final String id;
  final int v;
  final String ts;
  final ApprovalAnswer answer;

  @override
  Map<String, Object?> toJson() => {
        'type': 'approval.answer',
        'id': id,
        'v': v,
        'ts': ts,
        'answer': answer.toJson(),
      };
}

/// How Hindi is shown.
enum HindiScript {
  roman('roman'),
  devanagari('devanagari'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const HindiScript(this.wire);

  final String wire;

  static HindiScript fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// How much of it.
enum Humour {
  serious('serious'),
  light('light'),
  playful('playful'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const Humour(this.wire);

  final String wire;

  static Humour fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// How the assistant greets when the app starts (7.4).
enum GreetingMode {
  spoken('spoken'),
  text('text'),
  off('off'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const GreetingMode(this.wire);

  final String wire;

  static GreetingMode fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// Limits for the actions on the PC (10.3). The numbers are settings on the server. One from before the actions does not name them.
final class Acting {
  const Acting({required this.deleteAtMost, required this.readMegabytes, required this.readPages, required this.readWords, required this.pictureSide, required this.largePictureSide});

  factory Acting.fromJson(Map<String, Object?> json) => Acting(
        deleteAtMost: json['delete_at_most'] as int,
        readMegabytes: json['read_megabytes'] as int,
        readPages: json['read_pages'] as int,
        readWords: json['read_words'] as int,
        pictureSide: json['picture_side'] as int,
        largePictureSide: json['large_picture_side'] as int,
      );

  /// So many files can go to the Recycle Bin at once.
  final int deleteAtMost;
  /// A larger file is not read.
  final int readMegabytes;
  /// So many pages, slides or sheets of a document are read.
  final int readPages;
  /// So many words of a document are read.
  final int readWords;
  /// The longest side of a picture of the screen, in points.
  final int pictureSide;
  /// The same for a screen that is wider than 2560 points.
  final int largePictureSide;

  Map<String, Object?> toJson() => {
        'delete_at_most': deleteAtMost,
        'read_megabytes': readMegabytes,
        'read_pages': readPages,
        'read_words': readWords,
        'picture_side': pictureSide,
        'large_picture_side': largePictureSide,
      };
}

/// How the app listens (7.7, 8.3). The numbers are settings on the server. One from before the voice does not name them.
final class Listening {
  const Listening({required this.silenceMs, required this.followUpMs});

  factory Listening.fromJson(Map<String, Object?> json) => Listening(
        silenceMs: json['silence_ms'] as int,
        followUpMs: json['follow_up_ms'] as int,
      );

  /// So much silence ends what the user says.
  final int silenceMs;
  /// So long the microphone stays open after a reply.
  final int followUpMs;

  Map<String, Object?> toJson() => {
        'silence_ms': silenceMs,
        'follow_up_ms': followUpMs,
      };
}

/// Settings of the user that are the same on all devices (13.6). An older server does not name all of them.
final class Settings {
  const Settings({required this.character, required this.address, this.name_, required this.timeZone, this.city, required this.humour, required this.hindiScript, this.greeting, this.replyLength, this.greetingWeather, this.greetingNews, this.greetingPc});

  factory Settings.fromJson(Map<String, Object?> json) => Settings(
        character: Character.fromWire(json['character'] as String),
        address: json['address'] as String,
        name_: json['name'] == null ? null : json['name'] as String,
        timeZone: json['time_zone'] as String,
        city: json['city'] == null ? null : json['city'] as String,
        humour: Humour.fromWire(json['humour'] as String),
        hindiScript: HindiScript.fromWire(json['hindi_script'] as String),
        greeting: json['greeting'] == null ? null : GreetingMode.fromWire(json['greeting'] as String),
        replyLength: json['reply_length'] == null ? null : ReplyLength.fromWire(json['reply_length'] as String),
        greetingWeather: json['greeting_weather'] == null ? null : json['greeting_weather'] as bool,
        greetingNews: json['greeting_news'] == null ? null : json['greeting_news'] as bool,
        greetingPc: json['greeting_pc'] == null ? null : json['greeting_pc'] as bool,
      );

  final Character character;
  /// How the assistant addresses the user. Empty means not at all.
  final String address;
  /// First name.
  final String? name_;
  /// Such as Asia/Kolkata.
  final String timeZone;
  /// For the weather.
  final String? city;
  final Humour humour;
  final HindiScript hindiScript;
  final GreetingMode? greeting;
  final ReplyLength? replyLength;
  /// The first greeting of the day may speak of the weather, if the city is known (7.4).
  final bool? greetingWeather;
  /// It may speak of one headline.
  final bool? greetingNews;
  /// It may say that something about the PC needs attention.
  final bool? greetingPc;

  Map<String, Object?> toJson() => {
        'character': character.wire,
        'address': address,
        if (name_ != null) 'name': name_,
        'time_zone': timeZone,
        if (city != null) 'city': city,
        'humour': humour.wire,
        'hindi_script': hindiScript.wire,
        if (greeting != null) 'greeting': greeting!.wire,
        if (replyLength != null) 'reply_length': replyLength!.wire,
        if (greetingWeather != null) 'greeting_weather': greetingWeather,
        if (greetingNews != null) 'greeting_news': greetingNews,
        if (greetingPc != null) 'greeting_pc': greetingPc,
      };
}

/// Which of the two.
enum ReminderKind {
  reminder('reminder'),
  timer('timer'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const ReminderKind(this.wire);

  final String wire;

  static ReminderKind fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// A reminder or a timer that the PC shows at its time, also without a connection (10.3).
final class UpcomingReminder {
  const UpcomingReminder({required this.reminderId, required this.kind, required this.text, required this.dueAt, required this.inSeconds});

  factory UpcomingReminder.fromJson(Map<String, Object?> json) => UpcomingReminder(
        reminderId: json['reminder_id'] as String,
        kind: ReminderKind.fromWire(json['kind'] as String),
        text: json['text'] as String,
        dueAt: json['due_at'] as String,
        inSeconds: json['in_seconds'] as int,
      );

  final String reminderId;
  final ReminderKind kind;
  /// What it is about. Empty for a timer without a name.
  final String text;
  final String dueAt;
  /// How long from now, so that a wrong clock on the PC does not matter. Less than nothing if it is overdue.
  final int inSeconds;

  Map<String, Object?> toJson() => {
        'reminder_id': reminderId,
        'kind': kind.wire,
        'text': text,
        'due_at': dueAt,
        'in_seconds': inSeconds,
      };
}

/// One line of the page "Activity": something that the assistant has done, or was asked to do (10.4).
final class ActivityItem {
  const ActivityItem({required this.activityId, required this.at, required this.source, required this.action, required this.summary, required this.code, required this.undoId});

  factory ActivityItem.fromJson(Map<String, Object?> json) => ActivityItem(
        activityId: json['activity_id'] as int,
        at: json['at'] as String,
        source: Source.fromWire(json['source'] as String),
        action: json['action'] as String,
        summary: json['summary'] as String,
        code: ResultCode.fromWire(json['code'] as String),
        undoId: json['undo_id'] == null ? null : json['undo_id'] as String,
      );

  /// Counts up. A higher one is newer.
  final int activityId;
  final String at;
  final Source source;
  final String action;
  /// What happened, in one plain sentence.
  final String summary;
  final ResultCode code;
  /// Set if it could be undone. The PC knows whether it still can.
  final String? undoId;

  Map<String, Object?> toJson() => {
        'activity_id': activityId,
        'at': at,
        'source': source.wire,
        'action': action,
        'summary': summary,
        'code': code.wire,
        'undo_id': undoId,
      };
}

/// How much the assistant says when nobody asks for more.
enum ReplyLength {
  short('short'),
  normal('normal'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const ReplyLength(this.wire);

  final String wire;

  static ReplyLength fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// How often a reminder comes again.
enum Repeat {
  daily('daily'),
  weekdays('weekdays'),
  weekly('weekly'),
  monthly('monthly'),
  yearly('yearly'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const Repeat(this.wire);

  final String wire;

  static Repeat fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// The first message after connecting. From the PC and the phone.
final class HelloMessage implements AppToServer {
  const HelloMessage({required this.id, required this.v, required this.ts, required this.deviceId, required this.appVersion, required this.platform, required this.codecs, required this.catalogueVersion, this.lastMessageId});

  factory HelloMessage.fromJson(Map<String, Object?> json) => HelloMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        deviceId: json['device_id'] as String,
        appVersion: json['app_version'] as String,
        platform: Platform.fromWire(json['platform'] as String),
        codecs: [for (final e in json['codecs'] as List<Object?>) Codec.fromWire(e as String)],
        catalogueVersion: json['catalogue_version'] as int,
        lastMessageId: json['last_message_id'] == null ? null : json['last_message_id'] as String,
      );

  final String id;
  final int v;
  final String ts;
  final String deviceId;
  /// Version of the app, such as 0.1.0.
  final String appVersion;
  final Platform platform;
  /// What the app can send and play.
  final List<Codec> codecs;
  /// Version of the action list that the app knows.
  final int catalogueVersion;
  final String? lastMessageId;

  @override
  Map<String, Object?> toJson() => {
        'type': 'hello',
        'id': id,
        'v': v,
        'ts': ts,
        'device_id': deviceId,
        'app_version': appVersion,
        'platform': platform.wire,
        'codecs': [for (final e in codecs) e.wire],
        'catalogue_version': catalogueVersion,
        if (lastMessageId != null) 'last_message_id': lastMessageId,
      };
}

/// What started it. app_start means that the app has just been opened, and the assistant may greet. first_run means that the user has just finished setting the app up, so the assistant introduces itself. With announcement, the assistant says what "about" names.
enum SessionStartTrigger {
  hotkey('hotkey'),
  wakeWord('wake_word'),
  orb('orb'),
  typed('typed'),
  phone('phone'),
  appStart('app_start'),
  announcement('announcement'),
  firstRun('first_run'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const SessionStartTrigger(this.wire);

  final String wire;

  static SessionStartTrigger fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// A conversation begins.
final class SessionStartMessage implements AppToServer {
  const SessionStartMessage({required this.id, required this.v, required this.ts, required this.sessionId, required this.trigger, required this.codec, required this.pushToTalk, this.about});

  factory SessionStartMessage.fromJson(Map<String, Object?> json) => SessionStartMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        sessionId: json['session_id'] as String,
        trigger: SessionStartTrigger.fromWire(json['trigger'] as String),
        codec: Codec.fromWire(json['codec'] as String),
        pushToTalk: json['push_to_talk'] as bool,
        about: json['about'] == null ? null : json['about'] as String,
      );

  final String id;
  final int v;
  final String ts;
  final String sessionId;
  /// What started it. app_start means that the app has just been opened, and the assistant may greet. first_run means that the user has just finished setting the app up, so the assistant introduces itself. With announcement, the assistant says what "about" names.
  final SessionStartTrigger trigger;
  final Codec codec;
  /// True while the key is held to talk.
  final bool pushToTalk;
  final String? about;

  @override
  Map<String, Object?> toJson() => {
        'type': 'session.start',
        'id': id,
        'v': v,
        'ts': ts,
        'session_id': sessionId,
        'trigger': trigger.wire,
        'codec': codec.wire,
        'push_to_talk': pushToTalk,
        if (about != null) 'about': about,
      };
}

/// The user has stopped speaking.
final class SpeechEndMessage implements AppToServer {
  const SpeechEndMessage({required this.id, required this.v, required this.ts, required this.sessionId, required this.turn, required this.silenceMs});

  factory SpeechEndMessage.fromJson(Map<String, Object?> json) => SpeechEndMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        sessionId: json['session_id'] as String,
        turn: json['turn'] as int,
        silenceMs: json['silence_ms'] as int,
      );

  final String id;
  final int v;
  final String ts;
  final String sessionId;
  final int turn;
  /// How long the last word is ago. 0 for a key that was let go.
  final int silenceMs;

  @override
  Map<String, Object?> toJson() => {
        'type': 'speech.end',
        'id': id,
        'v': v,
        'ts': ts,
        'session_id': sessionId,
        'turn': turn,
        'silence_ms': silenceMs,
      };
}

/// The user has typed something.
final class TextInputMessage implements AppToServer {
  const TextInputMessage({required this.id, required this.v, required this.ts, this.sessionId, required this.text});

  factory TextInputMessage.fromJson(Map<String, Object?> json) => TextInputMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        sessionId: json['session_id'] == null ? null : json['session_id'] as String,
        text: json['text'] as String,
      );

  final String id;
  final int v;
  final String ts;
  final String? sessionId;
  /// What was typed.
  final String text;

  @override
  Map<String, Object?> toJson() => {
        'type': 'text.input',
        'id': id,
        'v': v,
        'ts': ts,
        if (sessionId != null) 'session_id': sessionId,
        'text': text,
      };
}

/// The user spoke over the assistant, or stopped it. The app has already fallen silent.
final class InterruptMessage implements AppToServer {
  const InterruptMessage({required this.id, required this.v, required this.ts, required this.sessionId, required this.turn, required this.heardMs});

  factory InterruptMessage.fromJson(Map<String, Object?> json) => InterruptMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        sessionId: json['session_id'] as String,
        turn: json['turn'] as int,
        heardMs: json['heard_ms'] as int,
      );

  final String id;
  final int v;
  final String ts;
  final String sessionId;
  final int turn;
  /// How much of the answer was heard.
  final int heardMs;

  @override
  Map<String, Object?> toJson() => {
        'type': 'interrupt',
        'id': id,
        'v': v,
        'ts': ts,
        'session_id': sessionId,
        'turn': turn,
        'heard_ms': heardMs,
      };
}

/// A reply has been heard, and how long the user waited for it (8.8).
final class TurnHeardMessage implements AppToServer {
  const TurnHeardMessage({required this.id, required this.v, required this.ts, required this.sessionId, required this.turn, required this.firstSoundMs, this.answerMs, required this.heardMs, this.lowered, this.paused, this.gaps});

  factory TurnHeardMessage.fromJson(Map<String, Object?> json) => TurnHeardMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        sessionId: json['session_id'] as String,
        turn: json['turn'] as int,
        firstSoundMs: json['first_sound_ms'] as int,
        answerMs: json['answer_ms'] == null ? null : json['answer_ms'] as int,
        heardMs: json['heard_ms'] as int,
        lowered: json['lowered'] == null ? null : json['lowered'] as int,
        paused: json['paused'] == null ? null : json['paused'] as int,
        gaps: json['gaps'] == null ? null : json['gaps'] as int,
      );

  final String id;
  final int v;
  final String ts;
  final String sessionId;
  final int turn;
  /// From the last word of the user to the first sound from the speakers.
  final int firstSoundMs;
  /// From the last word of the user to the first sound of the answer itself, if something ready-made came before it.
  final int? answerMs;
  /// How much of the reply was heard.
  final int heardMs;
  /// How often the reply got quieter for a moment because somebody seemed to speak, and nobody did.
  final int? lowered;
  /// How often it fell silent for that, and then went on.
  final int? paused;
  /// How often there was nothing to hear in the middle of it, because its sound did not come in time.
  final int? gaps;

  @override
  Map<String, Object?> toJson() => {
        'type': 'turn.heard',
        'id': id,
        'v': v,
        'ts': ts,
        'session_id': sessionId,
        'turn': turn,
        'first_sound_ms': firstSoundMs,
        if (answerMs != null) 'answer_ms': answerMs,
        'heard_ms': heardMs,
        if (lowered != null) 'lowered': lowered,
        if (paused != null) 'paused': paused,
        if (gaps != null) 'gaps': gaps,
      };
}

/// The user has closed the conversation.
final class SessionEndMessage implements AppToServer {
  const SessionEndMessage({required this.id, required this.v, required this.ts, required this.sessionId});

  factory SessionEndMessage.fromJson(Map<String, Object?> json) => SessionEndMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        sessionId: json['session_id'] as String,
      );

  final String id;
  final int v;
  final String ts;
  final String sessionId;

  @override
  Map<String, Object?> toJson() => {
        'type': 'session.end',
        'id': id,
        'v': v,
        'ts': ts,
        'session_id': sessionId,
      };
}

/// What an action did. From the PC.
final class ActionResultMessage implements AppToServer {
  const ActionResultMessage({required this.id, required this.v, required this.ts, required this.requestId, required this.result, this.waitedMs});

  factory ActionResultMessage.fromJson(Map<String, Object?> json) => ActionResultMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        requestId: json['request_id'] as String,
        result: ActionResult.fromJson(json['result'] as Map<String, Object?>),
        waitedMs: json['waited_ms'] == null ? null : json['waited_ms'] as int,
      );

  final String id;
  final int v;
  final String ts;
  final String requestId;
  final ActionResult result;
  /// How long the user had waited when it was done, from their last word on (8.8).
  final int? waitedMs;

  @override
  Map<String, Object?> toJson() => {
        'type': 'action.result',
        'id': id,
        'v': v,
        'ts': ts,
        'request_id': requestId,
        'result': result.toJson(),
        if (waitedMs != null) 'waited_ms': waitedMs,
      };
}

/// How far a long action is. From the PC.
final class ActionProgressMessage implements AppToServer {
  const ActionProgressMessage({required this.id, required this.v, required this.ts, required this.requestId, required this.done, required this.total});

  factory ActionProgressMessage.fromJson(Map<String, Object?> json) => ActionProgressMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        requestId: json['request_id'] as String,
        done: json['done'] as int,
        total: json['total'] as int,
      );

  final String id;
  final int v;
  final String ts;
  final String requestId;
  /// Done so far.
  final int done;
  /// Of how many.
  final int total;

  @override
  Map<String, Object?> toJson() => {
        'type': 'action.progress',
        'id': id,
        'v': v,
        'ts': ts,
        'request_id': requestId,
        'done': done,
        'total': total,
      };
}

/// The PC needs an approval before it acts.
final class ApprovalOpenMessage implements AppToServer {
  const ApprovalOpenMessage({required this.id, required this.v, required this.ts, required this.approval});

  factory ApprovalOpenMessage.fromJson(Map<String, Object?> json) => ApprovalOpenMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        approval: ApprovalQuestion.fromJson(json['approval'] as Map<String, Object?>),
      );

  final String id;
  final int v;
  final String ts;
  final ApprovalQuestion approval;

  @override
  Map<String, Object?> toJson() => {
        'type': 'approval.open',
        'id': id,
        'v': v,
        'ts': ts,
        'approval': approval.toJson(),
      };
}

/// What to do.
enum TaskControlCommand {
  pause('pause'),
  resume('resume'),
  stop('stop'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const TaskControlCommand(this.wire);

  final String wire;

  static TaskControlCommand fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// The user pauses, continues or stops a task.
final class TaskControlMessage implements AppToServer {
  const TaskControlMessage({required this.id, required this.v, required this.ts, required this.taskId, required this.command});

  factory TaskControlMessage.fromJson(Map<String, Object?> json) => TaskControlMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        taskId: json['task_id'] as String,
        command: TaskControlCommand.fromWire(json['command'] as String),
      );

  final String id;
  final int v;
  final String ts;
  final String taskId;
  /// What to do.
  final TaskControlCommand command;

  @override
  Map<String, Object?> toJson() => {
        'type': 'task.control',
        'id': id,
        'v': v,
        'ts': ts,
        'task_id': taskId,
        'command': command.wire,
      };
}

/// Which one.
enum QuickActionControl {
  lock('lock'),
  mute('mute'),
  unmute('unmute'),
  playPause('play_pause'),
  screenshot('screenshot'),
  sleep('sleep'),
  getFile('get_file'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const QuickActionControl(this.wire);

  final String wire;

  static QuickActionControl fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// One of the quick controls of the page "My PC" on the phone.
final class QuickActionMessage implements AppToServer {
  const QuickActionMessage({required this.id, required this.v, required this.ts, required this.control, this.path});

  factory QuickActionMessage.fromJson(Map<String, Object?> json) => QuickActionMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        control: QuickActionControl.fromWire(json['control'] as String),
        path: json['path'] == null ? null : json['path'] as String,
      );

  final String id;
  final int v;
  final String ts;
  /// Which one.
  final QuickActionControl control;
  /// The file, for get_file.
  final String? path;

  @override
  Map<String, Object?> toJson() => {
        'type': 'quick.action',
        'id': id,
        'v': v,
        'ts': ts,
        'control': control.wire,
        if (path != null) 'path': path,
      };
}

/// The PC has uploaded something for the phone.
final class TransferOfferMessage implements AppToServer {
  const TransferOfferMessage({required this.id, required this.v, required this.ts, required this.transfer});

  factory TransferOfferMessage.fromJson(Map<String, Object?> json) => TransferOfferMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        transfer: Transfer.fromJson(json['transfer'] as Map<String, Object?>),
      );

  final String id;
  final int v;
  final String ts;
  final Transfer transfer;

  @override
  Map<String, Object?> toJson() => {
        'type': 'transfer.offer',
        'id': id,
        'v': v,
        'ts': ts,
        'transfer': transfer.toJson(),
      };
}

/// A sign of life.
final class PingMessage implements AppToServer {
  const PingMessage({required this.id, required this.v, required this.ts});

  factory PingMessage.fromJson(Map<String, Object?> json) => PingMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
      );

  final String id;
  final int v;
  final String ts;

  @override
  Map<String, Object?> toJson() => {
        'type': 'ping',
        'id': id,
        'v': v,
        'ts': ts,
      };
}

/// The PC has shown a reminder or a timer, also if it had no connection then.
final class ReminderShownMessage implements AppToServer {
  const ReminderShownMessage({required this.id, required this.v, required this.ts, required this.reminderId, required this.dueAt});

  factory ReminderShownMessage.fromJson(Map<String, Object?> json) => ReminderShownMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        reminderId: json['reminder_id'] as String,
        dueAt: json['due_at'] as String,
      );

  final String id;
  final int v;
  final String ts;
  final String reminderId;
  final String dueAt;

  @override
  Map<String, Object?> toJson() => {
        'type': 'reminder.shown',
        'id': id,
        'v': v,
        'ts': ts,
        'reminder_id': reminderId,
        'due_at': dueAt,
      };
}

/// Which one.
enum ReminderAnswerAnswer {
  done('done'),
  snooze('snooze'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const ReminderAnswerAnswer(this.wire);

  final String wire;

  static ReminderAnswerAnswer fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// The user has clicked a button of a reminder.
final class ReminderAnswerMessage implements AppToServer {
  const ReminderAnswerMessage({required this.id, required this.v, required this.ts, required this.reminderId, required this.answer, this.minutes});

  factory ReminderAnswerMessage.fromJson(Map<String, Object?> json) => ReminderAnswerMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        reminderId: json['reminder_id'] as String,
        answer: ReminderAnswerAnswer.fromWire(json['answer'] as String),
        minutes: json['minutes'] == null ? null : json['minutes'] as int,
      );

  final String id;
  final int v;
  final String ts;
  final String reminderId;
  /// Which one.
  final ReminderAnswerAnswer answer;
  /// For snooze: how much later it comes again.
  final int? minutes;

  @override
  Map<String, Object?> toJson() => {
        'type': 'reminder.answer',
        'id': id,
        'v': v,
        'ts': ts,
        'reminder_id': reminderId,
        'answer': answer.wire,
        if (minutes != null) 'minutes': minutes,
      };
}

/// Something that the user has done in the app itself, such as a click on "Undo". It becomes a line of the page "Activity".
final class ActivityReportMessage implements AppToServer {
  const ActivityReportMessage({required this.id, required this.v, required this.ts, required this.action, required this.summary, required this.code});

  factory ActivityReportMessage.fromJson(Map<String, Object?> json) => ActivityReportMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        action: json['action'] as String,
        summary: json['summary'] as String,
        code: ResultCode.fromWire(json['code'] as String),
      );

  final String id;
  final int v;
  final String ts;
  final String action;
  /// What happened, in one plain sentence.
  final String summary;
  final ResultCode code;

  @override
  Map<String, Object?> toJson() => {
        'type': 'activity.report',
        'id': id,
        'v': v,
        'ts': ts,
        'action': action,
        'summary': summary,
        'code': code.wire,
      };
}

/// What the apps send to the server
sealed class AppToServer {
  /// Throws a [FormatException] if the content does not fit the kind of message.
  static AppToServer fromJson(Map<String, Object?> json) {
    try {
      return switch (json['type']) {
        'hello' => HelloMessage.fromJson(json),
        'session.start' => SessionStartMessage.fromJson(json),
        'speech.end' => SpeechEndMessage.fromJson(json),
        'text.input' => TextInputMessage.fromJson(json),
        'interrupt' => InterruptMessage.fromJson(json),
        'turn.heard' => TurnHeardMessage.fromJson(json),
        'session.end' => SessionEndMessage.fromJson(json),
        'action.result' => ActionResultMessage.fromJson(json),
        'action.progress' => ActionProgressMessage.fromJson(json),
        'approval.open' => ApprovalOpenMessage.fromJson(json),
        'approval.resolved' => ApprovalResolvedMessage.fromJson(json),
        'approval.answer' => ApprovalAnswerMessage.fromJson(json),
        'reminder.shown' => ReminderShownMessage.fromJson(json),
        'reminder.answer' => ReminderAnswerMessage.fromJson(json),
        'activity.report' => ActivityReportMessage.fromJson(json),
        'task.control' => TaskControlMessage.fromJson(json),
        'quick.action' => QuickActionMessage.fromJson(json),
        'pc.status' => PcStatusMessage.fromJson(json),
        'transfer.offer' => TransferOfferMessage.fromJson(json),
        'ping' => PingMessage.fromJson(json),
        _ => UnknownAppToServer(json),
      };
    } on TypeError {
      throw const FormatException('The content of this message does not fit its kind');
    }
  }

  Map<String, Object?> toJson();
}

/// A kind of message that this version does not know yet.
final class UnknownAppToServer implements AppToServer {
  const UnknownAppToServer(this.json);

  final Map<String, Object?> json;

  @override
  Map<String, Object?> toJson() => json;
}

/// The answer to hello.
final class WelcomeMessage implements ServerToApp {
  const WelcomeMessage({required this.id, required this.v, required this.ts, required this.user, required this.settings, required this.plan, required this.usage, this.listening, this.acting, required this.features, required this.minAppVersion, required this.resumed});

  factory WelcomeMessage.fromJson(Map<String, Object?> json) => WelcomeMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        user: User.fromJson(json['user'] as Map<String, Object?>),
        settings: Settings.fromJson(json['settings'] as Map<String, Object?>),
        plan: Plan.fromJson(json['plan'] as Map<String, Object?>),
        usage: Usage.fromJson(json['usage'] as Map<String, Object?>),
        listening: json['listening'] == null ? null : Listening.fromJson(json['listening'] as Map<String, Object?>),
        acting: json['acting'] == null ? null : Acting.fromJson(json['acting'] as Map<String, Object?>),
        features: {for (final e in (json['features'] as Map<String, Object?>).entries) e.key: e.value as bool},
        minAppVersion: json['min_app_version'] as String,
        resumed: json['resumed'] as bool,
      );

  final String id;
  final int v;
  final String ts;
  final User user;
  final Settings settings;
  final Plan plan;
  final Usage usage;
  final Listening? listening;
  final Acting? acting;
  /// Switches for features, set on the server.
  final Map<String, bool> features;
  /// Older apps have to update.
  final String minAppVersion;
  /// True if the messages missed since last_message_id follow.
  final bool resumed;

  @override
  Map<String, Object?> toJson() => {
        'type': 'welcome',
        'id': id,
        'v': v,
        'ts': ts,
        'user': user.toJson(),
        'settings': settings.toJson(),
        'plan': plan.toJson(),
        'usage': usage.toJson(),
        if (listening != null) 'listening': listening!.toJson(),
        if (acting != null) 'acting': acting!.toJson(),
        'features': features,
        'min_app_version': minAppVersion,
        'resumed': resumed,
      };
}

/// The voice is connected.
final class SessionReadyMessage implements ServerToApp {
  const SessionReadyMessage({required this.id, required this.v, required this.ts, required this.sessionId, required this.backupVoice, required this.speechRate});

  factory SessionReadyMessage.fromJson(Map<String, Object?> json) => SessionReadyMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        sessionId: json['session_id'] as String,
        backupVoice: json['backup_voice'] as bool,
        speechRate: json['speech_rate'] as int,
      );

  final String id;
  final int v;
  final String ts;
  final String sessionId;
  /// True while the replacement speaks.
  final bool backupVoice;
  /// How many samples a second the speech of the assistant has.
  final int speechRate;

  @override
  Map<String, Object?> toJson() => {
        'type': 'session.ready',
        'id': id,
        'v': v,
        'ts': ts,
        'session_id': sessionId,
        'backup_voice': backupVoice,
        'speech_rate': speechRate,
      };
}

/// Who says it.
enum CaptionWho {
  user('user'),
  assistant('assistant'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const CaptionWho(this.wire);

  final String wire;

  static CaptionWho fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// What is being said, as text.
final class CaptionMessage implements ServerToApp {
  const CaptionMessage({required this.id, required this.v, required this.ts, required this.sessionId, required this.turn, required this.who, required this.text, required this.final_});

  factory CaptionMessage.fromJson(Map<String, Object?> json) => CaptionMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        sessionId: json['session_id'] as String,
        turn: json['turn'] as int,
        who: CaptionWho.fromWire(json['who'] as String),
        text: json['text'] as String,
        final_: json['final'] as bool,
      );

  final String id;
  final int v;
  final String ts;
  final String sessionId;
  final int turn;
  /// Who says it.
  final CaptionWho who;
  /// The words so far.
  final String text;
  /// True when nothing more comes.
  final bool final_;

  @override
  Map<String, Object?> toJson() => {
        'type': 'caption',
        'id': id,
        'v': v,
        'ts': ts,
        'session_id': sessionId,
        'turn': turn,
        'who': who.wire,
        'text': text,
        'final': final_,
      };
}

/// What the orb shows. Once a reply is complete, listening or idle follows with the number of its turn: no more sound comes for it.
final class StateMessage implements ServerToApp {
  const StateMessage({required this.id, required this.v, required this.ts, this.sessionId, this.turn, required this.state});

  factory StateMessage.fromJson(Map<String, Object?> json) => StateMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        sessionId: json['session_id'] == null ? null : json['session_id'] as String,
        turn: json['turn'] == null ? null : json['turn'] as int,
        state: OrbState.fromWire(json['state'] as String),
      );

  final String id;
  final int v;
  final String ts;
  final String? sessionId;
  final int? turn;
  final OrbState state;

  @override
  Map<String, Object?> toJson() => {
        'type': 'state',
        'id': id,
        'v': v,
        'ts': ts,
        if (sessionId != null) 'session_id': sessionId,
        if (turn != null) 'turn': turn,
        'state': state.wire,
      };
}

/// Do this action. To the PC.
final class ActionRequestMessage implements ServerToApp {
  const ActionRequestMessage({required this.id, required this.v, required this.ts, required this.action, required this.parameters, required this.source, this.taskId, required this.untrustedContent, this.conversationId, this.mustAsk, this.unattended});

  factory ActionRequestMessage.fromJson(Map<String, Object?> json) => ActionRequestMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        action: json['action'] as String,
        parameters: json['parameters'] as Map<String, Object?>,
        source: Source.fromWire(json['source'] as String),
        taskId: json['task_id'] == null ? null : json['task_id'] as String,
        untrustedContent: json['untrusted_content'] as bool,
        conversationId: json['conversation_id'] == null ? null : json['conversation_id'] as String,
        mustAsk: json['must_ask'] == null ? null : json['must_ask'] as String,
        unattended: json['unattended'] == null ? null : json['unattended'] as bool,
      );

  final String id;
  final int v;
  final String ts;
  final String action;
  /// As described in shared/actions/. The PC checks them itself.
  final Map<String, Object?> parameters;
  final Source source;
  final String? taskId;
  /// Whether text from outside is in play in this conversation: from a web page, a file, the screen or the clipboard (10.4).
  final bool untrustedContent;
  final String? conversationId;
  /// Why the user has to be asked first, although the action would not need it (17.2). The server can only demand it, and never waive it.
  final String? mustAsk;
  /// A routine runs at its time, and nobody may be there. What needs an approval is not done then, and no card appears (10.4, rule 5).
  final bool? unattended;

  @override
  Map<String, Object?> toJson() => {
        'type': 'action.request',
        'id': id,
        'v': v,
        'ts': ts,
        'action': action,
        'parameters': parameters,
        'source': source.wire,
        if (taskId != null) 'task_id': taskId,
        'untrusted_content': untrustedContent,
        if (conversationId != null) 'conversation_id': conversationId,
        if (mustAsk != null) 'must_ask': mustAsk,
        if (unattended != null) 'unattended': unattended,
      };
}

/// Show this question. To the phone.
final class ApprovalRequestMessage implements ServerToApp {
  const ApprovalRequestMessage({required this.id, required this.v, required this.ts, required this.approval});

  factory ApprovalRequestMessage.fromJson(Map<String, Object?> json) => ApprovalRequestMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        approval: ApprovalQuestion.fromJson(json['approval'] as Map<String, Object?>),
      );

  final String id;
  final int v;
  final String ts;
  final ApprovalQuestion approval;

  @override
  Map<String, Object?> toJson() => {
        'type': 'approval.request',
        'id': id,
        'v': v,
        'ts': ts,
        'approval': approval.toJson(),
      };
}

/// How the task is.
enum TaskUpdateState {
  running('running'),
  paused('paused'),
  needsApproval('needs_approval'),
  waitingForAnswer('waiting_for_answer'),
  done('done'),
  stopped('stopped'),
  failed('failed'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const TaskUpdateState(this.wire);

  final String wire;

  static TaskUpdateState fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// How far a task is.
final class TaskUpdateMessage implements ServerToApp {
  const TaskUpdateMessage({required this.id, required this.v, required this.ts, required this.taskId, required this.title, required this.steps, this.currentStep, required this.state, this.text, this.created, this.undoIds});

  factory TaskUpdateMessage.fromJson(Map<String, Object?> json) => TaskUpdateMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        taskId: json['task_id'] as String,
        title: json['title'] as String,
        steps: [for (final e in json['steps'] as List<Object?>) TaskStep.fromJson(e as Map<String, Object?>)],
        currentStep: json['current_step'] == null ? null : json['current_step'] as int,
        state: TaskUpdateState.fromWire(json['state'] as String),
        text: json['text'] == null ? null : json['text'] as String,
        created: json['created'] == null ? null : [for (final e in json['created'] as List<Object?>) Created.fromJson(e as Map<String, Object?>)],
        undoIds: json['undo_ids'] == null ? null : [for (final e in json['undo_ids'] as List<Object?>) e as String],
      );

  final String id;
  final int v;
  final String ts;
  final String taskId;
  /// Title of the task.
  final String title;
  /// All steps.
  final List<TaskStep> steps;
  /// Counted from 1.
  final int? currentStep;
  /// How the task is.
  final TaskUpdateState state;
  /// What there is to read beside the steps: what the user is asked, why the task waits, or what has come of it.
  final String? text;
  /// Files and folders that the task has made, the most important first. A click opens them.
  final List<Created>? created;
  /// What of it can be undone, the last change first. To undo the task, all of them are undone in this order.
  final List<String>? undoIds;

  @override
  Map<String, Object?> toJson() => {
        'type': 'task.update',
        'id': id,
        'v': v,
        'ts': ts,
        'task_id': taskId,
        'title': title,
        'steps': [for (final e in steps) e.toJson()],
        if (currentStep != null) 'current_step': currentStep,
        'state': state.wire,
        if (text != null) 'text': text,
        if (created != null) 'created': [for (final e in created!) e.toJson()],
        if (undoIds != null) 'undo_ids': undoIds,
      };
}

/// An answer to read.
final class AnswerPanelMessage implements ServerToApp {
  const AnswerPanelMessage({required this.id, required this.v, required this.ts, this.sessionId, required this.text, required this.sources, required this.suggestions});

  factory AnswerPanelMessage.fromJson(Map<String, Object?> json) => AnswerPanelMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        sessionId: json['session_id'] == null ? null : json['session_id'] as String,
        text: json['text'] as String,
        sources: [for (final e in json['sources'] as List<Object?>) WebSource.fromJson(e as Map<String, Object?>)],
        suggestions: [for (final e in json['suggestions'] as List<Object?>) Suggestion.fromJson(e as Map<String, Object?>)],
      );

  final String id;
  final int v;
  final String ts;
  final String? sessionId;
  /// The answer.
  final String text;
  /// Where it comes from.
  final List<WebSource> sources;
  /// Up to two buttons.
  final List<Suggestion> suggestions;

  @override
  Map<String, Object?> toJson() => {
        'type': 'answer.panel',
        'id': id,
        'v': v,
        'ts': ts,
        if (sessionId != null) 'session_id': sessionId,
        'text': text,
        'sources': [for (final e in sources) e.toJson()],
        'suggestions': [for (final e in suggestions) e.toJson()],
      };
}

/// What is left of the allowance.
final class UsageMessage implements ServerToApp {
  const UsageMessage({required this.id, required this.v, required this.ts, required this.usage});

  factory UsageMessage.fromJson(Map<String, Object?> json) => UsageMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        usage: Usage.fromJson(json['usage'] as Map<String, Object?>),
      );

  final String id;
  final int v;
  final String ts;
  final Usage usage;

  @override
  Map<String, Object?> toJson() => {
        'type': 'usage',
        'id': id,
        'v': v,
        'ts': ts,
        'usage': usage.toJson(),
      };
}

/// What it is about.
enum NoticeKind {
  backupVoice('backup_voice'),
  minutesUsedUp('minutes_used_up'),
  planEnded('plan_ended'),
  movedToPhone('moved_to_phone'),
  signedInElsewhere('signed_in_elsewhere'),
  updateRequired('update_required'),
  fairUseLimit('fair_use_limit'),
  voiceDown('voice_down'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const NoticeKind(this.wire);

  final String wire;

  static NoticeKind fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// Something the user should know.
final class NoticeMessage implements ServerToApp {
  const NoticeMessage({required this.id, required this.v, required this.ts, required this.kind, required this.text});

  factory NoticeMessage.fromJson(Map<String, Object?> json) => NoticeMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        kind: NoticeKind.fromWire(json['kind'] as String),
        text: json['text'] as String,
      );

  final String id;
  final int v;
  final String ts;
  /// What it is about.
  final NoticeKind kind;
  /// One or two plain sentences.
  final String text;

  @override
  Map<String, Object?> toJson() => {
        'type': 'notice',
        'id': id,
        'v': v,
        'ts': ts,
        'kind': kind.wire,
        'text': text,
      };
}

/// A reminder or a timer is due. To the phone. The PC knows by itself, from reminders.upcoming.
final class ReminderFireMessage implements ServerToApp {
  const ReminderFireMessage({required this.id, required this.v, required this.ts, required this.reminderId, required this.kind, required this.text, required this.dueAt});

  factory ReminderFireMessage.fromJson(Map<String, Object?> json) => ReminderFireMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        reminderId: json['reminder_id'] as String,
        kind: ReminderKind.fromWire(json['kind'] as String),
        text: json['text'] as String,
        dueAt: json['due_at'] as String,
      );

  final String id;
  final int v;
  final String ts;
  final String reminderId;
  final ReminderKind kind;
  /// What to say.
  final String text;
  final String dueAt;

  @override
  Map<String, Object?> toJson() => {
        'type': 'reminder.fire',
        'id': id,
        'v': v,
        'ts': ts,
        'reminder_id': reminderId,
        'kind': kind.wire,
        'text': text,
        'due_at': dueAt,
      };
}

/// Something is ready to be fetched. To the phone.
final class TransferReadyMessage implements ServerToApp {
  const TransferReadyMessage({required this.id, required this.v, required this.ts, required this.transfer});

  factory TransferReadyMessage.fromJson(Map<String, Object?> json) => TransferReadyMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        transfer: Transfer.fromJson(json['transfer'] as Map<String, Object?>),
      );

  final String id;
  final int v;
  final String ts;
  final Transfer transfer;

  @override
  Map<String, Object?> toJson() => {
        'type': 'transfer.ready',
        'id': id,
        'v': v,
        'ts': ts,
        'transfer': transfer.toJson(),
      };
}

/// Something went wrong.
final class ErrorMessage implements ServerToApp {
  const ErrorMessage({required this.id, required this.v, required this.ts, required this.code, required this.message, this.about});

  factory ErrorMessage.fromJson(Map<String, Object?> json) => ErrorMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        code: json['code'] as String,
        message: json['message'] as String,
        about: json['about'] == null ? null : json['about'] as String,
      );

  final String id;
  final int v;
  final String ts;
  /// For programs.
  final String code;
  /// For people: what went wrong, and what to do.
  final String message;
  final String? about;

  @override
  Map<String, Object?> toJson() => {
        'type': 'error',
        'id': id,
        'v': v,
        'ts': ts,
        'code': code,
        'message': message,
        if (about != null) 'about': about,
      };
}

/// The answer to ping.
final class PongMessage implements ServerToApp {
  const PongMessage({required this.id, required this.v, required this.ts, required this.about});

  factory PongMessage.fromJson(Map<String, Object?> json) => PongMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        about: json['about'] as String,
      );

  final String id;
  final int v;
  final String ts;
  final String about;

  @override
  Map<String, Object?> toJson() => {
        'type': 'pong',
        'id': id,
        'v': v,
        'ts': ts,
        'about': about,
      };
}

/// The user does not want it any more, or nobody waits for it. What has not begun is not done: a question about an approval closes, and a countdown stops. To the PC.
final class ActionCancelMessage implements ServerToApp {
  const ActionCancelMessage({required this.id, required this.v, required this.ts, this.requestId});

  factory ActionCancelMessage.fromJson(Map<String, Object?> json) => ActionCancelMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        requestId: json['request_id'] == null ? null : json['request_id'] as String,
      );

  final String id;
  final int v;
  final String ts;
  /// Left out for everything that waits for the user on this PC, also what the server does not know of, such as a question about a file that they have clicked on.
  final String? requestId;

  @override
  Map<String, Object?> toJson() => {
        'type': 'action.cancel',
        'id': id,
        'v': v,
        'ts': ts,
        if (requestId != null) 'request_id': requestId,
      };
}

/// The assistant wants to say something by itself, such as how an action ended that the user has approved. The app begins a session for it when nobody is speaking, or never. To the PC.
final class AnnounceMessage implements ServerToApp {
  const AnnounceMessage({required this.id, required this.v, required this.ts, required this.announcementId});

  factory AnnounceMessage.fromJson(Map<String, Object?> json) => AnnounceMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        announcementId: json['announcement_id'] as String,
      );

  final String id;
  final int v;
  final String ts;
  final String announcementId;

  @override
  Map<String, Object?> toJson() => {
        'type': 'announce',
        'id': id,
        'v': v,
        'ts': ts,
        'announcement_id': announcementId,
      };
}

/// All reminders and timers of the next days, and those that were due and that nobody has seen. It takes the place of the list before.
final class RemindersUpcomingMessage implements ServerToApp {
  const RemindersUpcomingMessage({required this.id, required this.v, required this.ts, required this.reminders});

  factory RemindersUpcomingMessage.fromJson(Map<String, Object?> json) => RemindersUpcomingMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        reminders: [for (final e in json['reminders'] as List<Object?>) UpcomingReminder.fromJson(e as Map<String, Object?>)],
      );

  final String id;
  final int v;
  final String ts;
  /// The next one first.
  final List<UpcomingReminder> reminders;

  @override
  Map<String, Object?> toJson() => {
        'type': 'reminders.upcoming',
        'id': id,
        'v': v,
        'ts': ts,
        'reminders': [for (final e in reminders) e.toJson()],
      };
}

/// A new line for the page "Activity".
final class ActivityAddedMessage implements ServerToApp {
  const ActivityAddedMessage({required this.id, required this.v, required this.ts, required this.item});

  factory ActivityAddedMessage.fromJson(Map<String, Object?> json) => ActivityAddedMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        item: ActivityItem.fromJson(json['item'] as Map<String, Object?>),
      );

  final String id;
  final int v;
  final String ts;
  final ActivityItem item;

  @override
  Map<String, Object?> toJson() => {
        'type': 'activity.added',
        'id': id,
        'v': v,
        'ts': ts,
        'item': item.toJson(),
      };
}

/// Which of their lists.
enum PersonalChangedWhat {
  reminders('reminders'),
  memories('memories'),
  routines('routines'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const PersonalChangedWhat(this.wire);

  final String wire;

  static PersonalChangedWhat fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// Something of the user is not as it was any more, for example because they have asked the assistant for it. A page that shows it asks for it again.
final class PersonalChangedMessage implements ServerToApp {
  const PersonalChangedMessage({required this.id, required this.v, required this.ts, required this.what});

  factory PersonalChangedMessage.fromJson(Map<String, Object?> json) => PersonalChangedMessage(
        id: json['id'] as String,
        v: json['v'] as int,
        ts: json['ts'] as String,
        what: PersonalChangedWhat.fromWire(json['what'] as String),
      );

  final String id;
  final int v;
  final String ts;
  /// Which of their lists.
  final PersonalChangedWhat what;

  @override
  Map<String, Object?> toJson() => {
        'type': 'personal.changed',
        'id': id,
        'v': v,
        'ts': ts,
        'what': what.wire,
      };
}

/// What the server sends to the apps
sealed class ServerToApp {
  /// Throws a [FormatException] if the content does not fit the kind of message.
  static ServerToApp fromJson(Map<String, Object?> json) {
    try {
      return switch (json['type']) {
        'welcome' => WelcomeMessage.fromJson(json),
        'session.ready' => SessionReadyMessage.fromJson(json),
        'caption' => CaptionMessage.fromJson(json),
        'state' => StateMessage.fromJson(json),
        'action.request' => ActionRequestMessage.fromJson(json),
        'action.cancel' => ActionCancelMessage.fromJson(json),
        'approval.request' => ApprovalRequestMessage.fromJson(json),
        'approval.resolved' => ApprovalResolvedMessage.fromJson(json),
        'approval.answer' => ApprovalAnswerMessage.fromJson(json),
        'task.update' => TaskUpdateMessage.fromJson(json),
        'answer.panel' => AnswerPanelMessage.fromJson(json),
        'announce' => AnnounceMessage.fromJson(json),
        'usage' => UsageMessage.fromJson(json),
        'notice' => NoticeMessage.fromJson(json),
        'reminder.fire' => ReminderFireMessage.fromJson(json),
        'reminders.upcoming' => RemindersUpcomingMessage.fromJson(json),
        'activity.added' => ActivityAddedMessage.fromJson(json),
        'personal.changed' => PersonalChangedMessage.fromJson(json),
        'pc.status' => PcStatusMessage.fromJson(json),
        'transfer.ready' => TransferReadyMessage.fromJson(json),
        'error' => ErrorMessage.fromJson(json),
        'pong' => PongMessage.fromJson(json),
        _ => UnknownServerToApp(json),
      };
    } on TypeError {
      throw const FormatException('The content of this message does not fit its kind');
    }
  }

  Map<String, Object?> toJson();
}

/// A kind of message that this version does not know yet.
final class UnknownServerToApp implements ServerToApp {
  const UnknownServerToApp(this.json);

  final Map<String, Object?> json;

  @override
  Map<String, Object?> toJson() => json;
}

/// An account has one PC and one phone.
enum DeviceKind {
  pc('pc'),
  phone('phone'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const DeviceKind(this.wire);

  final String wire;

  static DeviceKind fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// The device that signs in.
final class DeviceInfo {
  const DeviceInfo({required this.installation, required this.kind, required this.platform, required this.name_, required this.appVersion});

  factory DeviceInfo.fromJson(Map<String, Object?> json) => DeviceInfo(
        installation: json['installation'] as String,
        kind: DeviceKind.fromWire(json['kind'] as String),
        platform: Platform.fromWire(json['platform'] as String),
        name_: json['name'] as String,
        appVersion: json['app_version'] as String,
      );

  /// Made by the app when it is installed, so that the server knows the same device again.
  final String installation;
  final DeviceKind kind;
  final Platform platform;
  /// Name of the device, such as OFFICE-PC.
  final String name_;
  /// Version of the app, such as 0.1.0.
  final String appVersion;

  Map<String, Object?> toJson() => {
        'installation': installation,
        'kind': kind.wire,
        'platform': platform.wire,
        'name': name_,
        'app_version': appVersion,
      };
}

/// POST /v1/auth/google. The app got the code from Google through the browser, and the server exchanges it.
final class GoogleSignIn {
  const GoogleSignIn({required this.code, required this.codeVerifier, required this.redirectUri, required this.nonce, required this.device, required this.adultConfirmed});

  factory GoogleSignIn.fromJson(Map<String, Object?> json) => GoogleSignIn(
        code: json['code'] as String,
        codeVerifier: json['code_verifier'] as String,
        redirectUri: json['redirect_uri'] as String,
        nonce: json['nonce'] as String,
        device: DeviceInfo.fromJson(json['device'] as Map<String, Object?>),
        adultConfirmed: json['adult_confirmed'] as bool,
      );

  /// The code from Google.
  final String code;
  /// The secret half of PKCE.
  final String codeVerifier;
  /// The address on which the app waited for the browser.
  final String redirectUri;
  /// Google puts it into its answer, which ties the answer to this sign-in.
  final String nonce;
  final DeviceInfo device;
  /// The user has confirmed to be 18 or older (decision 0005). The server creates no account without it.
  final bool adultConfirmed;

  Map<String, Object?> toJson() => {
        'code': code,
        'code_verifier': codeVerifier,
        'redirect_uri': redirectUri,
        'nonce': nonce,
        'device': device.toJson(),
        'adult_confirmed': adultConfirmed,
      };
}

/// POST /v1/auth/email/start. Sends a code to the address.
final class EmailStart {
  const EmailStart({required this.email});

  factory EmailStart.fromJson(Map<String, Object?> json) => EmailStart(
        email: json['email'] as String,
      );

  /// The address.
  final String email;

  Map<String, Object?> toJson() => {
        'email': email,
      };
}

/// The code is on its way. The answer is the same whether the address has an account or not.
final class EmailStarted {
  const EmailStarted({required this.codeId, required this.expiresInSeconds, required this.resendAfterSeconds});

  factory EmailStarted.fromJson(Map<String, Object?> json) => EmailStarted(
        codeId: json['code_id'] as String,
        expiresInSeconds: json['expires_in_seconds'] as int,
        resendAfterSeconds: json['resend_after_seconds'] as int,
      );

  final String codeId;
  /// How long the code can be used.
  final int expiresInSeconds;
  /// When a new code can be asked for.
  final int resendAfterSeconds;

  Map<String, Object?> toJson() => {
        'code_id': codeId,
        'expires_in_seconds': expiresInSeconds,
        'resend_after_seconds': resendAfterSeconds,
      };
}

/// POST /v1/auth/email/verify.
final class EmailVerify {
  const EmailVerify({required this.codeId, required this.code, required this.device, required this.adultConfirmed});

  factory EmailVerify.fromJson(Map<String, Object?> json) => EmailVerify(
        codeId: json['code_id'] as String,
        code: json['code'] as String,
        device: DeviceInfo.fromJson(json['device'] as Map<String, Object?>),
        adultConfirmed: json['adult_confirmed'] as bool,
      );

  final String codeId;
  /// The six digits from the email.
  final String code;
  final DeviceInfo device;
  /// The user has confirmed to be 18 or older (decision 0005). The server creates no account without it.
  final bool adultConfirmed;

  Map<String, Object?> toJson() => {
        'code_id': codeId,
        'code': code,
        'device': device.toJson(),
        'adult_confirmed': adultConfirmed,
      };
}

/// What the app needs to stay signed in.
final class Tokens {
  const Tokens({required this.accessToken, required this.expiresInSeconds, required this.refreshToken});

  factory Tokens.fromJson(Map<String, Object?> json) => Tokens(
        accessToken: json['access_token'] as String,
        expiresInSeconds: json['expires_in_seconds'] as int,
        refreshToken: json['refresh_token'] as String,
      );

  /// Proves who asks. Valid for a few minutes.
  final String accessToken;
  /// How long the access token is valid.
  final int expiresInSeconds;
  /// Good for one new pair of tokens. The app keeps it in the safe place of the system.
  final String refreshToken;

  Map<String, Object?> toJson() => {
        'access_token': accessToken,
        'expires_in_seconds': expiresInSeconds,
        'refresh_token': refreshToken,
      };
}

/// The device is signed in.
final class SignedIn implements SignInResult {
  const SignedIn({required this.tokens, required this.deviceId, required this.user, required this.newAccount});

  factory SignedIn.fromJson(Map<String, Object?> json) => SignedIn(
        tokens: Tokens.fromJson(json['tokens'] as Map<String, Object?>),
        deviceId: json['device_id'] as String,
        user: User.fromJson(json['user'] as Map<String, Object?>),
        newAccount: json['new_account'] as bool,
      );

  final Tokens tokens;
  final String deviceId;
  final User user;
  /// True if the account was just created.
  final bool newAccount;

  @override
  Map<String, Object?> toJson() => {
        'type': 'signed_in',
        'tokens': tokens.toJson(),
        'device_id': deviceId,
        'user': user.toJson(),
        'new_account': newAccount,
      };
}

/// The account already has another PC, or another phone. The app asks whether to move Beckon to this one (12.3).
final class DeviceTaken implements SignInResult {
  const DeviceTaken({required this.ticket, required this.otherDevice, required this.movesLeft});

  factory DeviceTaken.fromJson(Map<String, Object?> json) => DeviceTaken(
        ticket: json['ticket'] as String,
        otherDevice: json['other_device'] as String,
        movesLeft: json['moves_left'] as int,
      );

  /// Goes back with POST /v1/devices if the user says yes.
  final String ticket;
  /// Name of the device that would be signed out.
  final String otherDevice;
  /// How often Beckon can still be moved in these 30 days.
  final int movesLeft;

  @override
  Map<String, Object?> toJson() => {
        'type': 'device_taken',
        'ticket': ticket,
        'other_device': otherDevice,
        'moves_left': movesLeft,
      };
}

/// POST /v1/devices. Moves Beckon to this device and signs the other one out.
final class MoveDevice {
  const MoveDevice({required this.ticket});

  factory MoveDevice.fromJson(Map<String, Object?> json) => MoveDevice(
        ticket: json['ticket'] as String,
      );

  /// From the answer "device_taken".
  final String ticket;

  Map<String, Object?> toJson() => {
        'ticket': ticket,
      };
}

/// POST /v1/auth/refresh.
final class Refresh {
  const Refresh({required this.refreshToken});

  factory Refresh.fromJson(Map<String, Object?> json) => Refresh(
        refreshToken: json['refresh_token'] as String,
      );

  /// The last one that the app got.
  final String refreshToken;

  Map<String, Object?> toJson() => {
        'refresh_token': refreshToken,
      };
}

/// PATCH /v1/me. Only what changes.
final class ChangeSettings {
  const ChangeSettings({this.character, this.address, this.name_, this.timeZone, this.city, this.humour, this.hindiScript, this.greeting, this.replyLength, this.greetingWeather, this.greetingNews, this.greetingPc});

  factory ChangeSettings.fromJson(Map<String, Object?> json) => ChangeSettings(
        character: json['character'] == null ? null : Character.fromWire(json['character'] as String),
        address: json['address'] == null ? null : json['address'] as String,
        name_: json['name'] == null ? null : json['name'] as String,
        timeZone: json['time_zone'] == null ? null : json['time_zone'] as String,
        city: json['city'] == null ? null : json['city'] as String,
        humour: json['humour'] == null ? null : Humour.fromWire(json['humour'] as String),
        hindiScript: json['hindi_script'] == null ? null : HindiScript.fromWire(json['hindi_script'] as String),
        greeting: json['greeting'] == null ? null : GreetingMode.fromWire(json['greeting'] as String),
        replyLength: json['reply_length'] == null ? null : ReplyLength.fromWire(json['reply_length'] as String),
        greetingWeather: json['greeting_weather'] == null ? null : json['greeting_weather'] as bool,
        greetingNews: json['greeting_news'] == null ? null : json['greeting_news'] as bool,
        greetingPc: json['greeting_pc'] == null ? null : json['greeting_pc'] as bool,
      );

  final Character? character;
  /// How the assistant addresses the user. Empty means not at all.
  final String? address;
  /// First name.
  final String? name_;
  /// Such as Asia/Kolkata.
  final String? timeZone;
  /// For the weather.
  final String? city;
  final Humour? humour;
  final HindiScript? hindiScript;
  final GreetingMode? greeting;
  final ReplyLength? replyLength;
  /// The first greeting of the day may speak of the weather, if the city is known (7.4).
  final bool? greetingWeather;
  /// It may speak of one headline.
  final bool? greetingNews;
  /// It may say that something about the PC needs attention.
  final bool? greetingPc;

  Map<String, Object?> toJson() => {
        if (character != null) 'character': character!.wire,
        if (address != null) 'address': address,
        if (name_ != null) 'name': name_,
        if (timeZone != null) 'time_zone': timeZone,
        if (city != null) 'city': city,
        if (humour != null) 'humour': humour!.wire,
        if (hindiScript != null) 'hindi_script': hindiScript!.wire,
        if (greeting != null) 'greeting': greeting!.wire,
        if (replyLength != null) 'reply_length': replyLength!.wire,
        if (greetingWeather != null) 'greeting_weather': greetingWeather,
        if (greetingNews != null) 'greeting_news': greetingNews,
        if (greetingPc != null) 'greeting_pc': greetingPc,
      };
}

/// GET /v1/me.
final class Me {
  const Me({required this.user, required this.plan, required this.settings});

  factory Me.fromJson(Map<String, Object?> json) => Me(
        user: User.fromJson(json['user'] as Map<String, Object?>),
        plan: Plan.fromJson(json['plan'] as Map<String, Object?>),
        settings: Settings.fromJson(json['settings'] as Map<String, Object?>),
      );

  final User user;
  final Plan plan;
  final Settings settings;

  Map<String, Object?> toJson() => {
        'user': user.toJson(),
        'plan': plan.toJson(),
        'settings': settings.toJson(),
      };
}

/// A device of the account.
final class Device {
  const Device({required this.id, required this.kind, required this.platform, required this.name_, required this.appVersion, required this.lastSeenAt, required this.thisDevice});

  factory Device.fromJson(Map<String, Object?> json) => Device(
        id: json['id'] as String,
        kind: DeviceKind.fromWire(json['kind'] as String),
        platform: Platform.fromWire(json['platform'] as String),
        name_: json['name'] as String,
        appVersion: json['app_version'] as String,
        lastSeenAt: json['last_seen_at'] as String,
        thisDevice: json['this_device'] as bool,
      );

  final String id;
  final DeviceKind kind;
  final Platform platform;
  /// Name of the device.
  final String name_;
  /// Version of the app on it.
  final String appVersion;
  final String lastSeenAt;
  /// True for the one that asks.
  final bool thisDevice;

  Map<String, Object?> toJson() => {
        'id': id,
        'kind': kind.wire,
        'platform': platform.wire,
        'name': name_,
        'app_version': appVersion,
        'last_seen_at': lastSeenAt,
        'this_device': thisDevice,
      };
}

/// GET /v1/devices.
final class Devices {
  const Devices({required this.devices});

  factory Devices.fromJson(Map<String, Object?> json) => Devices(
        devices: [for (final e in json['devices'] as List<Object?>) Device.fromJson(e as Map<String, Object?>)],
      );

  /// At most one PC and one phone.
  final List<Device> devices;

  Map<String, Object?> toJson() => {
        'devices': [for (final e in devices) e.toJson()],
      };
}

/// GET /v1/app/config. What an app has to know before anybody has signed in.
final class AppConfig {
  const AppConfig({required this.minAppVersion, required this.protocolVersion, required this.features, required this.emailSignIn, this.googleClientId});

  factory AppConfig.fromJson(Map<String, Object?> json) => AppConfig(
        minAppVersion: json['min_app_version'] as String,
        protocolVersion: json['protocol_version'] as int,
        features: {for (final e in (json['features'] as Map<String, Object?>).entries) e.key: e.value as bool},
        emailSignIn: json['email_sign_in'] as bool,
        googleClientId: json['google_client_id'] == null ? null : json['google_client_id'] as String,
      );

  /// Older apps have to update.
  final String minAppVersion;
  final int protocolVersion;
  /// Switches for features.
  final Map<String, bool> features;
  /// Whether codes can be sent by email.
  final bool emailSignIn;
  /// Missing if signing in with Google is not set up.
  final String? googleClientId;

  Map<String, Object?> toJson() => {
        'min_app_version': minAppVersion,
        'protocol_version': protocolVersion,
        'features': features,
        'email_sign_in': emailSignIn,
        if (googleClientId != null) 'google_client_id': googleClientId,
      };
}

/// What went wrong.
final class Problem {
  const Problem({required this.code, required this.message});

  factory Problem.fromJson(Map<String, Object?> json) => Problem(
        code: json['code'] as String,
        message: json['message'] as String,
      );

  /// For programs.
  final String code;
  /// For people: what went wrong, and what to do.
  final String message;

  Map<String, Object?> toJson() => {
        'code': code,
        'message': message,
      };
}

/// The body of every answer that is not a success.
final class ErrorAnswer {
  const ErrorAnswer({required this.error});

  factory ErrorAnswer.fromJson(Map<String, Object?> json) => ErrorAnswer(
        error: Problem.fromJson(json['error'] as Map<String, Object?>),
      );

  final Problem error;

  Map<String, Object?> toJson() => {
        'error': error.toJson(),
      };
}

/// GET /v1/activity?before=ID. The lines before this one, or the newest.
final class ActivityPage {
  const ActivityPage({required this.items, required this.more});

  factory ActivityPage.fromJson(Map<String, Object?> json) => ActivityPage(
        items: [for (final e in json['items'] as List<Object?>) ActivityItem.fromJson(e as Map<String, Object?>)],
        more: json['more'] as bool,
      );

  /// The newest first.
  final List<ActivityItem> items;
  /// Whether there are older ones.
  final bool more;

  Map<String, Object?> toJson() => {
        'items': [for (final e in items) e.toJson()],
        'more': more,
      };
}

/// Whether it is still to come.
enum ReminderState {
  waiting('waiting'),
  done('done'),
  cancelled('cancelled'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const ReminderState(this.wire);

  final String wire;

  static ReminderState fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// A reminder or a timer on the page "Reminders" (13.4).
final class Reminder {
  const Reminder({required this.id, required this.kind, required this.text, required this.dueAt, required this.when_, this.repeat, required this.state, this.seconds});

  factory Reminder.fromJson(Map<String, Object?> json) => Reminder(
        id: json['id'] as String,
        kind: ReminderKind.fromWire(json['kind'] as String),
        text: json['text'] as String,
        dueAt: json['due_at'] as String,
        when_: json['when'] as String,
        repeat: json['repeat'] == null ? null : Repeat.fromWire(json['repeat'] as String),
        state: ReminderState.fromWire(json['state'] as String),
        seconds: json['seconds'] == null ? null : json['seconds'] as int,
      );

  final String id;
  final ReminderKind kind;
  /// What it is about. Empty for a timer without a name.
  final String text;
  final String dueAt;
  /// Date and time by the clock of the user, such as 2026-12-25T16:00. The next time of one that comes again.
  final String when_;
  final Repeat? repeat;
  /// Whether it is still to come.
  final ReminderState state;
  /// How long a timer runs in all.
  final int? seconds;

  Map<String, Object?> toJson() => {
        'id': id,
        'kind': kind.wire,
        'text': text,
        'due_at': dueAt,
        'when': when_,
        if (repeat != null) 'repeat': repeat!.wire,
        'state': state.wire,
        if (seconds != null) 'seconds': seconds,
      };
}

/// GET /v1/reminders.
final class RemindersPage {
  const RemindersPage({required this.coming, required this.past});

  factory RemindersPage.fromJson(Map<String, Object?> json) => RemindersPage(
        coming: [for (final e in json['coming'] as List<Object?>) Reminder.fromJson(e as Map<String, Object?>)],
        past: [for (final e in json['past'] as List<Object?>) Reminder.fromJson(e as Map<String, Object?>)],
      );

  /// Those that are still to come, the next one first.
  final List<Reminder> coming;
  /// Those of the last 30 days that have come, the newest first.
  final List<Reminder> past;

  Map<String, Object?> toJson() => {
        'coming': [for (final e in coming) e.toJson()],
        'past': [for (final e in past) e.toJson()],
      };
}

/// POST /v1/reminders. With "when" it is a reminder, and with "seconds" a timer.
final class NewReminder {
  const NewReminder({this.text, this.when_, this.repeat, this.seconds});

  factory NewReminder.fromJson(Map<String, Object?> json) => NewReminder(
        text: json['text'] == null ? null : json['text'] as String,
        when_: json['when'] == null ? null : json['when'] as String,
        repeat: json['repeat'] == null ? null : Repeat.fromWire(json['repeat'] as String),
        seconds: json['seconds'] == null ? null : json['seconds'] as int,
      );

  /// What it is about.
  final String? text;
  /// Date and time by the clock of the user, such as 2026-12-25T16:00.
  final String? when_;
  final Repeat? repeat;
  /// How long the timer runs.
  final int? seconds;

  Map<String, Object?> toJson() => {
        if (text != null) 'text': text,
        if (when_ != null) 'when': when_,
        if (repeat != null) 'repeat': repeat!.wire,
        if (seconds != null) 'seconds': seconds,
      };
}

/// How often it comes from now on.
enum ChangeReminderRepeat {
  never('never'),
  daily('daily'),
  weekdays('weekdays'),
  weekly('weekly'),
  monthly('monthly'),
  yearly('yearly'),

  /// A value that this version does not know yet.
  unknown('unknown');

  const ChangeReminderRepeat(this.wire);

  final String wire;

  static ChangeReminderRepeat fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}

/// PATCH /v1/reminders/ID. Only what changes.
final class ChangeReminder {
  const ChangeReminder({this.text, this.when_, this.repeat, this.snoozeMinutes});

  factory ChangeReminder.fromJson(Map<String, Object?> json) => ChangeReminder(
        text: json['text'] == null ? null : json['text'] as String,
        when_: json['when'] == null ? null : json['when'] as String,
        repeat: json['repeat'] == null ? null : ChangeReminderRepeat.fromWire(json['repeat'] as String),
        snoozeMinutes: json['snooze_minutes'] == null ? null : json['snooze_minutes'] as int,
      );

  /// What it is about.
  final String? text;
  /// Date and time by the clock of the user, such as 2026-12-25T16:00.
  final String? when_;
  /// How often it comes from now on.
  final ChangeReminderRepeat? repeat;
  /// Puts it off by this much: from now on if it has come, and from its own time on if it is still to come.
  final int? snoozeMinutes;

  Map<String, Object?> toJson() => {
        if (text != null) 'text': text,
        if (when_ != null) 'when': when_,
        if (repeat != null) 'repeat': repeat!.wire,
        if (snoozeMinutes != null) 'snooze_minutes': snoozeMinutes,
      };
}

/// Something that the assistant remembers about the user.
final class Fact {
  const Fact({required this.id, required this.text, required this.createdAt});

  factory Fact.fromJson(Map<String, Object?> json) => Fact(
        id: json['id'] as String,
        text: json['text'] as String,
        createdAt: json['created_at'] as String,
      );

  final String id;
  /// In one short sentence.
  final String text;
  final String createdAt;

  Map<String, Object?> toJson() => {
        'id': id,
        'text': text,
        'created_at': createdAt,
      };
}

/// GET /v1/memories.
final class FactsPage {
  const FactsPage({required this.facts});

  factory FactsPage.fromJson(Map<String, Object?> json) => FactsPage(
        facts: [for (final e in json['facts'] as List<Object?>) Fact.fromJson(e as Map<String, Object?>)],
      );

  /// The newest first.
  final List<Fact> facts;

  Map<String, Object?> toJson() => {
        'facts': [for (final e in facts) e.toJson()],
      };
}

/// POST /v1/memories, and PATCH /v1/memories/ID.
final class WriteFact {
  const WriteFact({required this.text});

  factory WriteFact.fromJson(Map<String, Object?> json) => WriteFact(
        text: json['text'] as String,
      );

  /// In one short sentence.
  final String text;

  Map<String, Object?> toJson() => {
        'text': text,
      };
}

/// One action of a routine.
final class RoutineStep {
  const RoutineStep({required this.action, required this.parameters});

  factory RoutineStep.fromJson(Map<String, Object?> json) => RoutineStep(
        action: json['action'] as String,
        parameters: json['parameters'] as Map<String, Object?>,
      );

  final String action;
  /// Its parameters, as the action list describes them.
  final Map<String, Object?> parameters;

  Map<String, Object?> toJson() => {
        'action': action,
        'parameters': parameters,
      };
}

/// A named set of actions (10.3).
final class Routine {
  const Routine({required this.id, required this.name_, required this.phrases, required this.steps, this.schedule, this.nextRun});

  factory Routine.fromJson(Map<String, Object?> json) => Routine(
        id: json['id'] as String,
        name_: json['name'] as String,
        phrases: [for (final e in json['phrases'] as List<Object?>) e as String],
        steps: [for (final e in json['steps'] as List<Object?>) RoutineStep.fromJson(e as Map<String, Object?>)],
        schedule: json['schedule'] == null ? null : json['schedule'] as String,
        nextRun: json['next_run'] == null ? null : json['next_run'] as String,
      );

  final String id;
  /// Its name.
  final String name_;
  /// What the user says to run it, besides its name.
  final List<String> phrases;
  /// What it does, one after another.
  final List<RoutineStep> steps;
  /// When it runs by itself: "daily 09:00", "weekdays 09:00", "mon,thu 18:30", or once at a date and time.
  final String? schedule;
  final String? nextRun;

  Map<String, Object?> toJson() => {
        'id': id,
        'name': name_,
        'phrases': phrases,
        'steps': [for (final e in steps) e.toJson()],
        if (schedule != null) 'schedule': schedule,
        if (nextRun != null) 'next_run': nextRun,
      };
}

/// GET /v1/routines.
final class RoutinesPage {
  const RoutinesPage({required this.routines});

  factory RoutinesPage.fromJson(Map<String, Object?> json) => RoutinesPage(
        routines: [for (final e in json['routines'] as List<Object?>) Routine.fromJson(e as Map<String, Object?>)],
      );

  /// By name.
  final List<Routine> routines;

  Map<String, Object?> toJson() => {
        'routines': [for (final e in routines) e.toJson()],
      };
}

/// POST /v1/routines, and PUT /v1/routines/ID.
final class WriteRoutine {
  const WriteRoutine({required this.name_, required this.phrases, required this.steps, this.schedule});

  factory WriteRoutine.fromJson(Map<String, Object?> json) => WriteRoutine(
        name_: json['name'] as String,
        phrases: [for (final e in json['phrases'] as List<Object?>) e as String],
        steps: [for (final e in json['steps'] as List<Object?>) RoutineStep.fromJson(e as Map<String, Object?>)],
        schedule: json['schedule'] == null ? null : json['schedule'] as String,
      );

  /// Its name.
  final String name_;
  /// What the user says to run it, besides its name.
  final List<String> phrases;
  /// What it does, one after another.
  final List<RoutineStep> steps;
  /// When it runs by itself. Missing if it runs only when the user says so.
  final String? schedule;

  Map<String, Object?> toJson() => {
        'name': name_,
        'phrases': phrases,
        'steps': [for (final e in steps) e.toJson()],
        if (schedule != null) 'schedule': schedule,
      };
}

/// POST /v1/routines/ID/run. If it waits for an approval or takes long, this says so, and the page "Activity" says later how it has ended.
final class RoutineRan {
  const RoutineRan({required this.ok, required this.summary});

  factory RoutineRan.fromJson(Map<String, Object?> json) => RoutineRan(
        ok: json['ok'] as bool,
        summary: json['summary'] as String,
      );

  /// Whether it has done what it is there for.
  final bool ok;
  /// What came of it, in one plain sentence.
  final String summary;

  Map<String, Object?> toJson() => {
        'ok': ok,
        'summary': summary,
      };
}

/// The answer to a sign-in.
sealed class SignInResult {
  /// Throws a [FormatException] if the content does not fit the kind of message.
  static SignInResult fromJson(Map<String, Object?> json) {
    try {
      return switch (json['type']) {
        'signed_in' => SignedIn.fromJson(json),
        'device_taken' => DeviceTaken.fromJson(json),
        _ => UnknownSignInResult(json),
      };
    } on TypeError {
      throw const FormatException('The content of this message does not fit its kind');
    }
  }

  Map<String, Object?> toJson();
}

/// A kind of message that this version does not know yet.
final class UnknownSignInResult implements SignInResult {
  const UnknownSignInResult(this.json);

  final Map<String, Object?> json;

  @override
  Map<String, Object?> toJson() => json;
}

/// Version of the action list, which the app names in its first message.
const int catalogueVersion = 3;

/// The ids of all actions. The phone never carries one out itself, so it needs no more than this.
const List<String> actionIds = [
  'app.open',
  'app.close',
  'app.switch',
  'app.minimise',
  'system.volume',
  'system.media',
  'system.brightness',
  'system.bluetooth',
  'system.lock',
  'system.sleep',
  'system.power',
  'system.screenshot',
  'files.find',
  'files.open',
  'files.new_folder',
  'files.move_rename',
  'files.delete',
  'files.read',
  'create.spreadsheet',
  'create.document',
  'create.note',
  'create.email_draft',
  'web.open',
  'web.search_play',
  'web.live_answer',
  'web.research_report',
  'screen.explain',
  'clipboard',
  'type_text',
  'reminders',
  'memory',
  'routines',
  'pc.status',
  'pc.slow',
  'phone.send_screenshot',
  'phone.send_file',
  'start_task',
  'task.control',
  'undo_last',
  'beckon.control',
];

/// A piece of sound on the connection between an app and the server (8.2). It is binary: a head of fixed length, and after it the sound. In a number, the highest byte comes first.
final class SoundFrame {
  const SoundFrame({required this.sessionId, required this.turn, required this.number, required this.codec, this.quiet = false, this.firstWords = false, required this.sound});

  /// The conversation. Its id has to be a UUID.
  final String sessionId;
  /// The turn that it belongs to.
  final int turn;
  /// Number of the piece within the conversation, counted from 0, for each direction by itself.
  final int number;
  /// How the sound is packed.
  final Codec codec;
  /// From the app: nobody speaks in this piece, as far as the app can tell. The user may have finished.
  final bool quiet;
  /// From the server: a few words that were spoken beforehand. The answer itself still follows.
  final bool firstWords;
  final Uint8List sound;

  /// Throws a [FormatException] if the id of the conversation is no UUID, or if the codec is unknown.
  Uint8List pack() {
    final id = sessionId.replaceAll('-', '');
    if (id.length != 32) throw const FormatException('A conversation with sound needs a UUID as its id');
    final bytes = Uint8List(28 + sound.length);
    final view = ByteData.sublistView(bytes);
    bytes[0] = 1;
    bytes[1] = switch (codec) {
      Codec.pcm16 => 1,
      Codec.opus => 2,
      Codec.unknown => throw const FormatException('This codec cannot be sent'),
    };
    bytes[2] = (quiet ? 1 : 0) | (firstWords ? 2 : 0);
    for (var i = 0; i < 16; i++) {
      bytes[4 + i] = int.parse(id.substring(2 * i, 2 * i + 2), radix: 16);
    }
    view.setUint32(20, turn);
    view.setUint32(24, number);
    bytes.setAll(28, sound);
    return bytes;
  }

  /// Null if this is no piece of sound, or one of a kind that this version does not know.
  static SoundFrame? read(Uint8List bytes) {
    if (bytes.length <= 28 || bytes[0] != 1) return null;
    final codec = switch (bytes[1]) {
      1 => Codec.pcm16,
      2 => Codec.opus,
      _ => null,
    };
    if (codec == null) return null;
    final view = ByteData.sublistView(bytes);
    final hex = [for (final byte in bytes.sublist(4, 20)) byte.toRadixString(16).padLeft(2, '0')].join();
    final flags = bytes[2];
    return SoundFrame(
      sessionId: [hex.substring(0, 8), hex.substring(8, 12), hex.substring(12, 16), hex.substring(16, 20), hex.substring(20)].join('-'),
      turn: view.getUint32(20),
      number: view.getUint32(24),
      codec: codec,
      quiet: flags & 1 != 0,
      firstWords: flags & 2 != 0,
      sound: Uint8List.sublistView(bytes, 28),
    );
  }
}

/// Version of the protocol. It goes up when an older app would misunderstand a message.
const int protocolVersion = 1;
