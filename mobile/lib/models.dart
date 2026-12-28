import 'api.dart';

class Membership {
  Membership.fromJson(Json data)
      : id = data['id'] as String,
        name = data['name']?.toString() ?? 'Clinic',
        doctor = data['doctor']?.toString() ?? '',
        timing = data['timing']?.toString() ?? '',
        duration = (data['duration'] as num?)?.toInt() ?? 7,
        role = data['role']?.toString() ?? '',
        status = data['status']?.toString() ?? '',
        subscription = object(data['subscription']);
  final String id, name, doctor, timing, role, status;
  final int duration;
  final Json subscription;
  bool get isOwner => role == 'clinic';
  bool get isReceptionist => role == 'reception';
  bool get supported => isOwner || isReceptionist;
  bool get active => supported && status == 'Active' &&
      subscription['status'] == 'Active';
  String get roleLabel => isOwner ? 'Clinic / Doctor' : 'Assistant / Receptionist';
  String get plan => subscription['plan']?.toString() ?? 'No plan';
  String get expiry {
    final value = subscription['expiresAt'];
    if (value is! num) return '—';
    final d = DateTime.fromMillisecondsSinceEpoch(value.toInt(), isUtc: true)
        .add(const Duration(hours: 5, minutes: 30));
    return '${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}/${d.year} (IST)';
  }
}

class QueueToken {
  QueueToken.fromJson(Json data)
      : id = data['id'] as String,
        number = (data['number'] as num).toInt(),
        alias = data['alias']?.toString() ?? 'Walk-in visitor',
        status = data['status']?.toString() ?? 'Waiting',
        calledAt = (data['called_at'] as num?)?.toInt();
  final String id, alias, status;
  final int number;
  final int? calledAt;
}
