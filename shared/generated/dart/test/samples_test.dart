// The same sample messages are read by the Dart, the Rust and the TypeScript types (spec 18.1), so that the three can
// never drift apart.

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:beckon_protocol/beckon_protocol.dart';
import 'package:test/test.dart';

Map<String, Map<String, Object?>> samples(String folder) {
  final files = Directory('../../protocol/samples/$folder').listSync().whereType<File>().toList()
    ..sort((a, b) => a.path.compareTo(b.path));
  return {
    for (final file in files)
      file.uri.pathSegments.last.replaceAll('.json', ''): jsonDecode(file.readAsStringSync()) as Map<String, Object?>,
  };
}

void main() {
  test('every message from the apps survives the way there and back', () {
    final all = samples('app-to-server');
    expect(all, hasLength(20));
    all.forEach((name, json) {
      final message = AppToServer.fromJson(json);
      expect(message, isNot(isA<UnknownAppToServer>()), reason: name);
      expect(jsonDecode(jsonEncode(message.toJson())), json, reason: name);
    });
  });

  test('every message from the server survives the way there and back', () {
    final all = samples('server-to-app');
    expect(all, hasLength(21));
    all.forEach((name, json) {
      final message = ServerToApp.fromJson(json);
      expect(message, isNot(isA<UnknownServerToApp>()), reason: name);
      expect(jsonDecode(jsonEncode(message.toJson())), json, reason: name);
    });
  });

  test('an older app carries on when the server is newer', () {
    final all = samples('newer-server');
    expect(ServerToApp.fromJson(all['unknown-type']!), isA<UnknownServerToApp>());
    expect(ServerToApp.fromJson(all['unknown-field']!), isA<NoticeMessage>());
    expect((ServerToApp.fromJson(all['unknown-value']!) as StateMessage).state, OrbState.unknown);
    expect(all, hasLength(3));
  });

  test('a newer app carries on when the server is older', () {
    expect(ServerToApp.fromJson(samples('older-server')['before-the-voice']!), isA<WelcomeMessage>());
  });

  test('a message whose content does not fit is a FormatException, and no crash', () {
    final json = samples('app-to-server')['interrupt']!;
    for (final wrong in <Object?>[1.5, '12', null]) {
      expect(() => AppToServer.fromJson({...json, 'heard_ms': wrong}), throwsFormatException);
    }
  });

  test('a piece of sound survives the way there and back', () {
    Uint8List bytesOf(Object? hex) {
      final digits = (hex! as String).replaceAll(' ', '');
      return Uint8List.fromList([for (var i = 0; i < digits.length; i += 2) int.parse(digits.substring(i, i + 2), radix: 16)]);
    }

    final all = samples('sound');
    expect(all, hasLength(2));
    all.forEach((name, json) {
      final bytes = bytesOf(json['bytes']);
      final frame = SoundFrame.read(bytes)!;
      expect([frame.sessionId, frame.turn, frame.number, frame.codec.wire, frame.quiet, frame.firstWords],
          [json['session_id'], json['turn'], json['number'], json['codec'], json['quiet'], json['first_words']], reason: name);
      expect(frame.sound, bytesOf(json['sound']), reason: name);
      expect(frame.pack(), bytes, reason: name);
      expect(SoundFrame.read(Uint8List.sublistView(bytes, 0, 28)), isNull);
      expect(SoundFrame.read(Uint8List.fromList([2, ...bytes.skip(1)])), isNull);
      expect(SoundFrame.read(Uint8List.fromList([1, 9, ...bytes.skip(2)])), isNull);
    });
    expect(() => SoundFrame(sessionId: 'conv-0001', turn: 1, number: 0, codec: Codec.pcm16, sound: Uint8List(2)).pack(), throwsFormatException);
  });

  test('a printed message never shows its content', () {
    for (final json in samples('app-to-server').values) {
      expect(AppToServer.fromJson(json).toString(), startsWith("Instance of '"));
    }
  });

  test('all actions are known', () => expect(actionIds.toSet(), hasLength(40)));
}
