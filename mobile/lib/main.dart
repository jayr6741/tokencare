import 'dart:async';
import 'dart:math';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart' show defaultTargetPlatform, TargetPlatform;
import 'package:flutter/services.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:url_launcher/url_launcher.dart';
import 'api.dart';
import 'config.dart';
import 'models.dart';

const teal = Color(0xff087e75);
const ink = Color(0xff142d3b);
const canvas = Color(0xfff3f7f8);
const muted = Color(0xff56727b);
const pale = Color(0xffe3f4ef);
const border = Color(0xffdfe9eb);
const darkTeal = Color(0xff095a55);
// The iOS app is a sign-in-only companion for existing clinic accounts.
// Billing and new-account registration stay outside the iOS app.
bool get isIOSApp => defaultTargetPlatform == TargetPlatform.iOS;

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  try {
    final baseUrl = await loadMobileBaseUrl();
    runApp(ClinicFlowApp(api: ClinicApi(baseUrl: baseUrl)));
  } catch (error) {
    if (error is! ArgumentError && error is! FormatException) rethrow;
    runApp(const MaterialApp(
      debugShowCheckedModeBanner: false,
      home: Scaffold(
        body: SafeArea(child: Center(child: Padding(
          padding: EdgeInsets.all(24),
          child: Text('TokenCare server is not configured. Please contact your clinic administrator.'),
        ))),
      ),
    ));
  }
}

class ClinicFlowApp extends StatelessWidget {
  const ClinicFlowApp({super.key, required this.api});
  final ClinicApi api;
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'TokenCare',
    debugShowCheckedModeBanner: false,
    theme: ThemeData(
      useMaterial3: true,
      colorScheme: ColorScheme.fromSeed(seedColor: teal, primary: teal, surface: Colors.white),
      textTheme: const TextTheme(
        headlineMedium: TextStyle(fontSize: 30, fontWeight: FontWeight.w800, letterSpacing: -1.1, color: ink),
        titleLarge: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, letterSpacing: -.5, color: ink),
        titleMedium: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: ink),
        bodyMedium: TextStyle(fontSize: 14, height: 1.4, color: ink),
        bodySmall: TextStyle(fontSize: 12, height: 1.4, color: muted)),
      navigationBarTheme: const NavigationBarThemeData(
        backgroundColor: Colors.white, indicatorColor: pale, height: 70,
        labelBehavior: NavigationDestinationLabelBehavior.alwaysShow),
      dividerTheme: const DividerThemeData(color: border, thickness: 1),
      scaffoldBackgroundColor: canvas,
      appBarTheme: const AppBarTheme(
        backgroundColor: Colors.white, foregroundColor: ink, elevation: 0,
        centerTitle: false),
      cardTheme: CardThemeData(
        color: Colors.white, elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20), side: const BorderSide(color: border)),
        margin: EdgeInsets.zero),
      inputDecorationTheme: InputDecorationTheme(
        filled: true, fillColor: const Color(0xfff8fbfb),
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 17),
        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: border)),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: teal, width: 1.5)),
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(14))),
      filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(
        minimumSize: const Size(0, 56),
        textStyle: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)))),
    ),
    home: SessionScreen(api: api),
  );
}

String message(Object e) => e is ApiException ? e.message : 'Something went wrong. Please try again.';
void toast(BuildContext context, String text) =>
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

Future<void> openWeb(BuildContext context, ClinicApi api, String path) async {
  try {
    if (!await launchUrl(api.web(path), mode: LaunchMode.externalApplication)) {
      if (context.mounted) toast(context, 'Could not open the website.');
    }
  } catch (_) {
    if (context.mounted) toast(context, 'Could not open the website.');
  }
}

class SessionScreen extends StatefulWidget {
  const SessionScreen({super.key, required this.api});
  final ClinicApi api;
  @override
  State<SessionScreen> createState() => _SessionScreenState();
}
class _SessionScreenState extends State<SessionScreen> {
  Json? session;
  bool loading = true;
  String? error;
  @override
  void initState() { super.initState(); unawaited(restore()); }
  Future<void> restore() async {
    setState(() { loading = true; error = null; });
    try {
      await widget.api.restore();
      final result = await widget.api.me();
      if (mounted) setState(() { session = result; loading = false; });
    } catch (e) {
      if (mounted) setState(() { error = message(e); loading = false; });
    }
  }
  void update(Json data) => setState(() { session = data; error = null; loading = false; });
  Future<void> reload() async {
    try { final data = await widget.api.me(); if (mounted) update(data); }
    catch (e) { if (mounted) toast(context, message(e)); }
  }
  Future<void> signOut() async {
    String? warning;
    try { await widget.api.logout(); }
    catch (_) { warning = 'Signed out on this device. Server session revocation could not be confirmed.'; }
    if (mounted) {
      update({'user': null, 'clinics': []});
      if (warning != null) toast(context, warning);
    }
  }
  @override
  Widget build(BuildContext context) {
    if (loading) return const Scaffold(body: Center(child: TokenCareLoader(brand: true)));
    if (error != null) return Scaffold(body: Center(child: Padding(
      padding: const EdgeInsets.all(24), child: Column(mainAxisSize: MainAxisSize.min, children: [
        const Icon(Icons.wifi_off_rounded, size: 48), const SizedBox(height: 16),
        Text(error!, textAlign: TextAlign.center),
        const SizedBox(height: 16), FilledButton(onPressed: restore, child: const Text('Retry')),
      ]))));
    if (session?['user'] == null) return LoginScreen(api: widget.api, onSuccess: update);
    final memberships = objects(session?['clinics'])
        .map(Membership.fromJson).where((m) => m.supported).toList();
    return Workspace(api: widget.api, memberships: memberships, onSignOut: signOut,
      onSessionRefresh: reload, onSessionExpired: () => update({'user': null, 'clinics': []}));
  }
}

class Logo extends StatelessWidget {
  const Logo({super.key});
  @override
  Widget build(BuildContext context) => Row(mainAxisSize: MainAxisSize.min, children: [
    Container(width: 44, height: 44, decoration: BoxDecoration(
      color: teal, borderRadius: BorderRadius.circular(14)),
      child: const Icon(Icons.medical_services_outlined, size: 25, color: Colors.white)),
    const SizedBox(width: 10),
    const Text('TokenCare', style: TextStyle(fontSize: 23, fontWeight: FontWeight.w800, color: ink)),
  ]);
}

// Loading surfaces use the same TokenCare colors as the web app.
class TokenCareLoader extends StatelessWidget {
  const TokenCareLoader({super.key, this.brand = false});
  final bool brand;
  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Loading TokenCare', liveRegion: true,
    child: Column(mainAxisSize: MainAxisSize.min, children: [
      SizedBox(width: 94, height: 94, child: Stack(alignment: Alignment.center, children: [
        SizedBox.expand(child: CircularProgressIndicator(strokeWidth: 3, color: teal,
          backgroundColor: pale, value: MediaQuery.disableAnimationsOf(context) ? .65 : null)),
        Container(width: 64, height: 64, decoration: BoxDecoration(
          color: teal, borderRadius: BorderRadius.circular(20)),
          child: const Icon(Icons.medical_services_outlined, size: 34, color: Colors.white)),
      ])),
      if (brand) ...[
        const SizedBox(height: 18),
        const Text('TokenCare', style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: ink)),
      ],
      const SizedBox(height: 20),
      SizedBox(width: 120, child: ClipRRect(borderRadius: BorderRadius.circular(6),
        child: LinearProgressIndicator(minHeight: 4, color: teal, backgroundColor: pale,
          value: MediaQuery.disableAnimationsOf(context) ? .65 : null))),
    ]),
  );
}

class LoginHeader extends StatelessWidget {
  const LoginHeader({super.key});
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(23),
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(24),
      gradient: const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight,
        colors: [ink, darkTeal])),
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        Container(width: 45, height: 45,
          decoration: BoxDecoration(color: Colors.white.withValues(alpha: .14), borderRadius: BorderRadius.circular(14)),
          child: const Icon(Icons.medical_services_outlined, color: Colors.white, size: 26)),
        const SizedBox(width: 12),
        const Flexible(child: Text('TokenCare', style: TextStyle(color: Colors.white,
          fontSize: 25, letterSpacing: -.6, fontWeight: FontWeight.w800))),
      ]),
      const SizedBox(height: 30),
      const Text('Clinic staff\nworkspace', style: TextStyle(color: Colors.white,
        fontSize: 27, fontWeight: FontWeight.w800, height: 1.16, letterSpacing: -.7)),
      const SizedBox(height: 10),
      const Text('For doctors and receptionists.', style: TextStyle(color: Color(0xffc2e5e2), fontSize: 14)),
    ]),
  );
}

class EmptyState extends StatelessWidget {
  const EmptyState({super.key, required this.icon, required this.title, required this.detail});
  final IconData icon;
  final String title, detail;
  @override
  Widget build(BuildContext context) => Card(child: Padding(
    padding: const EdgeInsets.symmetric(vertical: 25, horizontal: 18),
    child: Column(children: [
      Container(width: 54, height: 54, decoration: BoxDecoration(color: pale, borderRadius: BorderRadius.circular(18)),
        child: Icon(icon, color: teal, size: 28)),
      const SizedBox(height: 12),
      Text(title, textAlign: TextAlign.center, style: Theme.of(context).textTheme.titleMedium),
      const SizedBox(height: 4),
      Text(detail, textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodySmall),
    ]),
  ));
}

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.api, required this.onSuccess});
  final ClinicApi api;
  final ValueChanged<Json> onSuccess;
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}
class _LoginScreenState extends State<LoginScreen> {
  final email = TextEditingController(), password = TextEditingController(), invite = TextEditingController();
  final form = GlobalKey<FormState>();
  bool register = false, obscure = true, busy = false;
  String? error;
  @override
  void dispose() { email.dispose(); password.dispose(); invite.dispose(); super.dispose(); }
  Future<void> submit() async {
    if (busy || !form.currentState!.validate()) return;
    setState(() { busy = true; error = null; });
    try {
      final data = register && !isIOSApp
          ? await widget.api.register(email.text.trim(), password.text, invite.text.trim())
          : await widget.api.login(email.text.trim(), password.text);
      if (mounted) { password.clear(); widget.onSuccess(data); }
    } catch (e) { if (mounted) setState(() => error = message(e)); }
    finally { if (mounted) setState(() => busy = false); }
  }
  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(child: Center(child: SingleChildScrollView(
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 440),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const LoginHeader(),
          const SizedBox(height: 20),
          Card(child: Padding(padding: const EdgeInsets.all(22),
          child: Form(key: form, child: AutofillGroup(child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(register ? 'Join your clinic' : 'Welcome back',
              style: Theme.of(context).textTheme.headlineMedium),
            const SizedBox(height: 8),
            Text(register ? 'Register using your receptionist invitation code.'
                : 'Sign in to manage your clinic.', style: const TextStyle(color: muted)),
            const SizedBox(height: 24),
            TextFormField(controller: email, keyboardType: TextInputType.emailAddress,
              autofillHints: const [AutofillHints.email], textInputAction: TextInputAction.next,
              decoration: const InputDecoration(labelText: 'Email address', prefixIcon: Icon(Icons.mail_outline)),
              validator: (v) => v == null || !RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(v.trim()) ? 'Enter a valid email.' : null),
            const SizedBox(height: 14),
            TextFormField(controller: password, obscureText: obscure, maxLength: 128,
              textInputAction: register ? TextInputAction.next : TextInputAction.done,
              onFieldSubmitted: (_) { if (!register) unawaited(submit()); },
              autofillHints: [register ? AutofillHints.newPassword : AutofillHints.password],
              decoration: InputDecoration(labelText: 'Password', prefixIcon: const Icon(Icons.lock_outline),
                counterText: '', suffixIcon: IconButton(
                  tooltip: obscure ? 'Show password' : 'Hide password',
                  onPressed: () => setState(() => obscure = !obscure),
                  icon: Icon(obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined))),
              validator: (v) => v == null || v.isEmpty ? 'Enter your password.'
                : register && v.length < 10 ? 'Use at least 10 characters.' : null),
            if (register) ...[
              const SizedBox(height: 14),
              TextFormField(controller: invite, decoration: const InputDecoration(labelText: 'Invitation code'),
                maxLength: 32, autocorrect: false,
                validator: (v) => !RegExp(r'^[a-fA-F0-9]{32}$').hasMatch(v?.trim() ?? '') ? 'Enter the 32-character invitation code.' : null),
            ],
            const SizedBox(height: 16),
            if (error != null) Padding(padding: const EdgeInsets.only(bottom: 14),
              child: Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
            FilledButton(onPressed: busy ? null : submit,
              child: busy ? const SizedBox(height: 22, width: 22, child: CircularProgressIndicator(strokeWidth: 2))
                : Text(register ? 'Register & join' : 'Sign in')),
            const SizedBox(height: 12),
            if (!isIOSApp) ...[
              TextButton(onPressed: busy ? null : () => setState(() { register = !register; error = null; }),
                child: Text(register ? 'Already registered? Sign in' : 'Have an invitation? Register')),
              TextButton(onPressed: () => openWeb(context, widget.api, '/register'),
                child: const Text('New clinic? Register on website')),
            ] else const Text('Use your existing clinic account. Contact your clinic administrator if you need access.',
                textAlign: TextAlign.center, style: TextStyle(color: muted, fontSize: 12)),
          ],
        ))))),
        const SizedBox(height: 20),
        const Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          Icon(Icons.lock_outline, size: 15, color: muted), SizedBox(width: 6),
          Flexible(child: Text('Secure clinic account login', style: TextStyle(color: muted, fontSize: 12))),
        ]),
      ]),
      ),
    ))),
  );
}

class Workspace extends StatefulWidget {
  const Workspace({super.key, required this.api, required this.memberships,
    required this.onSignOut, required this.onSessionRefresh, required this.onSessionExpired});
  final ClinicApi api;
  final List<Membership> memberships;
  final Future<void> Function() onSignOut, onSessionRefresh;
  final VoidCallback onSessionExpired;
  @override
  State<Workspace> createState() => _WorkspaceState();
}
class _WorkspaceState extends State<Workspace> with WidgetsBindingObserver {
  Membership? clinic;
  List<QueueToken> tokens = [];
  Timer? timer;
  bool fetching = false, busy = false, foreground = true, snapshotReady = false;
  String? error;
  int page = 0, generation = 0;
  String? pendingManualId, pendingManualAlias;
  String newRequestId() { final random = Random.secure(); return List.generate(16, (_) => random.nextInt(256).toRadixString(16).padLeft(2,'0')).join(); }
  ClinicApi get api => widget.api;
  String get base => api.clinicPath(clinic!.id);
  QueueToken? get serving {
    for (final t in tokens) { if (t.status == 'Serving') return t; }
    return null;
  }
  List<QueueToken> get waiting => tokens.where((t) => t.status == 'Waiting').toList();
  List<QueueToken> get missed => tokens.where((t) => t.status == 'Missed').toList();
  @override
  void initState() {
    super.initState(); WidgetsBinding.instance.addObserver(this);
    clinic = widget.memberships.isNotEmpty ? widget.memberships.first : null;
    unawaited(refresh());
    timer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (foreground && !busy && !fetching) unawaited(refresh());
    });
  }
  @override
  void didUpdateWidget(covariant Workspace oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (clinic == null || !widget.memberships.any((m) => m.id == clinic!.id)) {
      select(widget.memberships.isEmpty ? null : widget.memberships.first);
    }
  }
  @override
  void dispose() { timer?.cancel(); WidgetsBinding.instance.removeObserver(this); super.dispose(); }
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    foreground = state == AppLifecycleState.resumed;
    if (foreground) unawaited(refresh());
  }
  void select(Membership? value) {
    if (!mounted) return;
    setState(() { generation++; clinic = value; tokens = []; page = 0; error = null; fetching = false; snapshotReady = false; pendingManualId = null; pendingManualAlias = null; });
    unawaited(refresh());
  }
  Future<void> refresh() async {
    if (!mounted || clinic == null || fetching) return;
    final seq = generation, path = base;
    setState(() => fetching = true);
    try {
      final profile = await api.get(path);
      if (profile['clinic'] is! Map || profile['subscription'] is! Map) {
        throw const ApiException(502, 'Clinic response is incomplete.');
      }
      final next = Membership.fromJson({...object(profile['clinic']), 'subscription': profile['subscription']});
      if (next.id != clinic?.id || !next.supported) {
        if (seq != generation) return;
        throw const ApiException(403, 'Clinic access was removed.');
      }
      List<QueueToken> updated = [];
      if (next.active) {
        final queue = await api.get('$path/queue');
        if (queue['tokens'] is! List) {
          throw const ApiException(502, 'Queue response is incomplete. Please refresh.');
        }
        updated = objects(queue['tokens']).map(QueueToken.fromJson).toList();
      }
      if (mounted && seq == generation) setState(() {
        if (clinic?.isOwner != next.isOwner && page > 2) page = 0;
        clinic = next; tokens = updated; error = null; snapshotReady = true;
      });
    } catch (e) {
      if (!mounted || seq != generation) return;
      if (e is ApiException && e.status == 401) {
        await api.clearSession();
        if (mounted) widget.onSessionExpired();
      } else if (e is ApiException && e.status == 403) {
        setState(() { tokens = []; snapshotReady = false; error = 'Clinic access was removed.'; });
        await widget.onSessionRefresh();
      } else {
        setState(() { error = message(e); });
      }
    } finally { if (mounted && seq == generation) setState(() => fetching = false); }
  }
  Future<T?> action<T>(Future<T> Function() work) async {
    if (busy || error != null || clinic?.active != true) return null;
    setState(() => busy = true);
    try { final result = await work(); await refresh(); return result; }
    catch (e) {
      if (mounted) toast(context, message(e));
      await refresh(); return null;
    } finally { if (mounted) setState(() => busy = false); }
  }
  Future<void> generateToken() async {
    final alias = await showDialog<String>(context: context, builder: (_) => const AliasDialog());
    if (alias == null || !mounted) return;
    // Keep the same request ID if the previous response was lost. The server
    // returns the original token instead of allocating another one.
    if (pendingManualId == null || pendingManualAlias != alias) {
      pendingManualId = newRequestId(); pendingManualAlias = alias;
    }
    final result = await action(() => api.post('$base/queue', {'alias': alias, 'requestId': pendingManualId}));
    if (!mounted || result == null) return;
    pendingManualId = null; pendingManualAlias = null;
    await showDialog<void>(context: context, builder: (c) => AlertDialog(
      scrollable: true,
      title: const Text('Token generated'),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        const Icon(Icons.check_circle_rounded, color: teal, size: 48),
        Text('#${result['number']}', style: const TextStyle(fontSize: 60, fontWeight: FontWeight.w800, color: teal)),
        const Text('Tell this number to the patient.', textAlign: TextAlign.center),
      ]),
      actions: [FilledButton(onPressed: () => Navigator.pop(c), child: const Text('Done'))],
    ));
  }
  Future<void> next() async {
    final current = serving?.id, calledAt = serving?.calledAt;
    await refresh();
    if (!mounted || error != null) return;
    if (serving?.id != current || serving?.calledAt != calledAt) {
      toast(context, 'Queue changed on another device. Check the current token.');
      return;
    }
    await action(() => api.post('$base/queue/next', {'expectedServingId': current, 'expectedCalledAt': calledAt}));
  }
  Future<void> skip(QueueToken t) async {
    final path = base;
    final yes = await confirm(context, 'Skip token #${t.number}?', 'Mark this patient as absent and call the next waiting token.');
    if (!yes || !mounted || clinic == null || base != path) return;
    await action(() => api.post('$path/queue/skip', {'expectedServingId': t.id, 'expectedCalledAt': t.calledAt}));
  }
  Future<void> rejoin(QueueToken t, String placement) async {
    final path = base;
    await action(() => api.post('$path/queue/${Uri.encodeComponent(t.id)}/rejoin', {'placement': placement, 'expectedCalledAt': t.calledAt}));
  }
  Future<void> cancel(QueueToken t) async {
    final path = base;
    final yes = await confirm(context, 'Cancel token #${t.number}?', 'The patient’s token will be cancelled.');
    if (yes && mounted && clinic != null && base == path) await action(() => api.post('$path/queue/${Uri.encodeComponent(t.id)}/cancel'));
  }
  Future<void> join() async {
    final code = await showDialog<String>(context: context, builder: (_) => const TextEntryDialog(
      title: 'Join a clinic', label: 'Invitation code', button: 'Join clinic', maxLength: 32));
    if (code == null || !mounted) return;
    try { await api.post('/api/auth/accept-invite', {'inviteCode': code}); await widget.onSessionRefresh(); }
    catch (e) { if (mounted) toast(context, message(e)); }
  }
  Widget wrap(List<Widget> children, {bool pullRefresh = true}) {
    final content = ListView(padding: const EdgeInsets.fromLTRB(18, 12, 18, 30),
      physics: const AlwaysScrollableScrollPhysics(),
      children: [Center(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 720),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children)))]);
    return pullRefresh ? RefreshIndicator(onRefresh: refresh, child: content) : content;
  }
  @override
  Widget build(BuildContext context) {
    final c = clinic;
    if (c == null) return Scaffold(appBar: AppBar(title: const Logo(), actions: [
      IconButton(onPressed: widget.onSignOut, tooltip: 'Sign out', icon: const Icon(Icons.logout))]),
      body: wrap([
        const SizedBox(height: 30), const Icon(Icons.local_hospital_outlined, size: 68, color: teal),
        const Text('Join your clinic', style: TextStyle(fontSize: 26, fontWeight: FontWeight.bold), textAlign: TextAlign.center),
        const SizedBox(height: 12), const Text('You do not have a staff membership yet. Ask the clinic owner for an invitation.', textAlign: TextAlign.center),
        const SizedBox(height: 24), FilledButton(onPressed: join, child: const Text('Enter invitation code')),
        if (!isIOSApp) TextButton(onPressed: () => openWeb(context, api, '/dashboard'), child: const Text('Register a clinic on website')),
      ]));
    final tabs = [
      const NavigationDestination(icon: Icon(Icons.format_list_numbered), label: 'Queue'),
      const NavigationDestination(icon: Icon(Icons.history), label: 'History'),
      const NavigationDestination(icon: Icon(Icons.qr_code_2), label: 'QR'),
      if (c.isOwner) const NavigationDestination(icon: Icon(Icons.people_outline), label: 'Users'),
      const NavigationDestination(icon: Icon(Icons.settings_outlined), label: 'More'),
    ];
    return Scaffold(
      appBar: AppBar(title: const Logo(), actions: [
        IconButton(onPressed: busy ? null : refresh, tooltip: 'Refresh', icon: const Icon(Icons.refresh)),
        IconButton(onPressed: busy ? null : widget.onSignOut, tooltip: 'Sign out', icon: const Icon(Icons.logout)),
      ]),
      body: SafeArea(top: false, bottom: !c.active || !snapshotReady, child: Column(children: [
        if (fetching || busy) const LinearProgressIndicator(minHeight: 2),
        Padding(padding: const EdgeInsets.fromLTRB(18, 10, 18, 4), child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Flexible(child: Container(padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                decoration: BoxDecoration(color: pale, borderRadius: BorderRadius.circular(8)),
                child: Text(c.roleLabel, style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: teal)))),
              if (c.isOwner && snapshotReady && c.active && c.plan.isNotEmpty) ...[
                const SizedBox(width: 8),
                Flexible(child: Text(c.plan, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11, color: muted))),
              ],
            ]),
            const SizedBox(height: 5),
            if (widget.memberships.length > 1)
              DropdownButtonFormField<String>(value: c.id, isExpanded: true,
                decoration: const InputDecoration(labelText: 'Clinic'),
                items: widget.memberships.map((m) => DropdownMenuItem(value: m.id, child: Text(m.name, overflow: TextOverflow.ellipsis))).toList(),
                onChanged: busy ? null : (id) { if (id != null) select(widget.memberships.firstWhere((m) => m.id == id)); })
            else Text(c.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800, letterSpacing: -.4, color: ink)),
          ])),
        if (error != null) Padding(padding: const EdgeInsets.fromLTRB(18, 6, 18, 0),
          child: Card(child: Padding(padding: const EdgeInsets.all(12),
            child: Row(children: [const Icon(Icons.cloud_off, color: Colors.orange),
              const SizedBox(width: 10), Expanded(child: Text(snapshotReady ? 'Sync paused. $error' : error!)),
              TextButton(onPressed: refresh, child: const Text('Retry'))])))),
        Expanded(child: !snapshotReady
          ? Center(child: error == null
            ? const TokenCareLoader()
            : OutlinedButton.icon(onPressed: refresh, icon: const Icon(Icons.refresh), label: const Text('Retry connection')))
          : !c.active ? lock(c) : switch (page) {
          0 => queuePage(),
          1 => historyPage(),
          2 => qrPage(c),
          3 when c.isOwner => UsersPage(key: ValueKey(c.id), api: api, membership: c,
            enabled: error == null),
          _ => morePage(c),
        }),
      ])),
      bottomNavigationBar: c.active && snapshotReady ? NavigationBar(
        selectedIndex: page.clamp(0, tabs.length - 1).toInt(),
        onDestinationSelected: busy ? null : (index) => setState(() => page = index),
        destinations: tabs) : null,
    );
  }
  Future<void> requestTrialExtension(Membership c) async {
    if (busy || !c.isOwner || c.subscription['canRequestExtension'] != true) return;
    final reason = await showDialog<String>(context: context, builder: (_) => const TrialExtensionDialog());
    if (reason == null || !mounted || clinic?.id != c.id || busy) return;
    setState(() => busy = true);
    try {
      await api.post('$base/trial-extension', {'reason': reason});
      if (mounted) toast(context, 'Trial extension requested. Awaiting approval.');
      await refresh();
    } catch (e) {
      if (mounted) toast(context, message(e));
    } finally { if (mounted) setState(() => busy = false); }
  }
  Widget lock(Membership c) => wrap([
    const SizedBox(height: 26), Card(child: Padding(padding: const EdgeInsets.all(26),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const Icon(Icons.lock_outline_rounded, size: 60, color: teal),
        const SizedBox(height: 16),
        Text(c.status == 'Suspended' ? 'Clinic suspended' : c.subscription['status'] == 'Expired' ? 'Plan expired' : 'Clinic is locked',
          textAlign: TextAlign.center, style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w800)),
        const SizedBox(height: 10),
        Text(c.status == 'Suspended' ? 'Contact platform support.'
          : isIOSApp ? 'Your clinic account does not currently have access. Contact your clinic administrator or account support.'
          : c.isOwner ? 'Activate or renew your plan to use the queue.' : 'Ask your clinic owner to activate or renew the plan.', textAlign: TextAlign.center),
        const SizedBox(height: 18),
        Text('Plan: ${c.plan}\nValid until: ${c.expiry}', textAlign: TextAlign.center),
        const SizedBox(height: 18),
        if (c.isOwner && c.status == 'Active' && c.subscription['canRequestExtension'] == true) ...[
          if (object(c.subscription['extensionRequest'])['status'] == 'Pending')
            const Text('Trial extension requested. Awaiting Super Admin approval.', textAlign: TextAlign.center)
          else ...[
            if (object(c.subscription['extensionRequest'])['status'] == 'Rejected')
              const Text('Previous extension request was declined.', textAlign: TextAlign.center),
            OutlinedButton.icon(onPressed: busy ? null : () => requestTrialExtension(c),
              icon: const Icon(Icons.schedule), label: const Text('Request trial extension')),
          ],
          const SizedBox(height: 12),
        ],
        if (!isIOSApp && c.isOwner && c.status != 'Suspended') FilledButton.icon(
          onPressed: () => openWeb(context, api, '/dashboard'),
          icon: const Icon(Icons.open_in_new), label: const Text('Manage plan on website')),
        OutlinedButton(onPressed: refresh, child: const Text('Check access again')),
        TextButton(onPressed: join, child: const Text('Join another clinic')),
      ]))),
  ]);
  Widget queuePage() {
    final current = serving;
    final assistant = clinic?.isReceptionist == true;
    final enabled = !busy && error == null && !fetching;
    return wrap([
      Row(children: [
        Expanded(child: Text(assistant ? 'Assistant workspace' : 'Doctor consultation', style: const TextStyle(fontSize: 25, fontWeight: FontWeight.w800, color: ink))),
        Container(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(color: const Color(0xffe2f4ee), borderRadius: BorderRadius.circular(30)),
          child: Text(error == null ? 'Live' : 'Sync paused', style: TextStyle(color: error == null ? teal : muted, fontWeight: FontWeight.w700, fontSize: 12))),
      ]),
      const SizedBox(height: 12),
      OutlinedButton.icon(
        onPressed: clinic == null ? null : () async {
          await Navigator.of(context).push(MaterialPageRoute<void>(
            builder: (_) => AdvanceAppointmentsPage(api: api, membership: clinic!)));
          if (mounted) unawaited(refresh());
        },
        icon: const Icon(Icons.event_available_outlined),
        label: const Text('Advance appointments'),
      ),
      if (assistant) ...[
        const SizedBox(height: 12),
        Card(color: const Color(0xffeaf6f3), child: Padding(padding: const EdgeInsets.all(16), child:
          Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Text('Register a patient', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: ink)),
            const SizedBox(height: 6),
            const Text('Create a token without a phone or QR scan.', style: TextStyle(color: muted)),
            const SizedBox(height: 12),
            FilledButton.icon(onPressed: enabled ? generateToken : null, icon: const Icon(Icons.add_circle_outline), label: const Text('Generate token')),
            const SizedBox(height: 12),
            Text(waiting.isEmpty ? 'Next in queue: —' : 'Next in queue: #${waiting.first.number}', style: const TextStyle(fontWeight: FontWeight.w700, color: ink)),
          ]))),
      ],
      const SizedBox(height: 12),
      Row(children: [
        Expanded(child: metric('Waiting', waiting.length, Icons.groups_2_outlined)),
        const SizedBox(width: 10),
        Expanded(child: metric('Completed', tokens.where((t) => t.status == 'Completed').length, Icons.check_circle_outline)),
      ]),
      const SizedBox(height: 14),
      Container(padding: const EdgeInsets.all(22), decoration: BoxDecoration(
        gradient: const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight,
          colors: [ink, darkTeal]), borderRadius: BorderRadius.circular(24)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            Icon(Icons.circle, color: Color(0xffa9e8cf), size: 8),
            SizedBox(width: 7),
            Text('NOW SERVING', style: TextStyle(color: Color(0xffd1efea), fontWeight: FontWeight.w700, letterSpacing: 1.1, fontSize: 12)),
          ]),
          const SizedBox(height: 4),
          AnimatedSwitcher(duration: const Duration(milliseconds: 220),
            child: Text(current == null ? '—' : '#${current.number}', key: ValueKey(current?.number),
              textAlign: TextAlign.center, style: TextStyle(fontSize: assistant ? 44 : 70, height: 1.2, color: Colors.white, fontWeight: FontWeight.w800))),
          Text(current?.alias ?? 'No active token', textAlign: TextAlign.center, style: const TextStyle(color: Color(0xffd1efea), fontSize: 15)),
          const SizedBox(height: 20),
          FilledButton.icon(onPressed: enabled && (current != null || waiting.isNotEmpty) ? next : null,
            style: FilledButton.styleFrom(backgroundColor: const Color(0xff9ee7d3), foregroundColor: ink),
            icon: const Icon(Icons.skip_next), label: Text(current == null ? 'Call next patient' : 'Complete & call next')),
          if (current != null) ...[
            const SizedBox(height: 8),
            OutlinedButton.icon(onPressed: enabled ? () => skip(current) : null,
              style: OutlinedButton.styleFrom(foregroundColor: const Color(0xffffdf9d), side: const BorderSide(color: Color(0xffffdf9d))),
              icon: const Icon(Icons.person_off_outlined), label: const Text('Skip — patient absent')),
          ],
        ])),
      if (!assistant) ...[
        const SizedBox(height: 14),
        OutlinedButton.icon(onPressed: enabled ? generateToken : null, icon: const Icon(Icons.add_circle_outline), label: const Text('Generate token')),
        const SizedBox(height: 6),
        const Text('For walk-in patients. No phone required.', textAlign: TextAlign.center, style: TextStyle(color: muted, fontSize: 12)),
      ],
      const SizedBox(height: 22),
      const Text('Waiting list', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: ink)),
      const SizedBox(height: 8),
      if (waiting.isEmpty) const EmptyState(icon: Icons.groups_outlined, title: 'No patients waiting', detail: 'New tokens will appear here.'),
      for (final t in waiting) Padding(padding: const EdgeInsets.only(bottom: 8),
        child: tokenTile(t, trailing: IconButton(tooltip: 'Cancel token ${t.number}', onPressed: enabled ? () => cancel(t) : null, icon: const Icon(Icons.cancel_outlined)))),
      const SizedBox(height: 18),
      Text('Missed tokens (${missed.length})', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: ink)),
      const SizedBox(height: 6),
      if (missed.isEmpty) const Text('No missed tokens.', style: TextStyle(color: muted)),
      if (missed.isNotEmpty) const Text('When the patient returns, rejoin using the same token. The current consultation continues.', style: TextStyle(color: muted)),
      for (final t in missed) Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          ListTile(contentPadding: EdgeInsets.zero, leading: CircleAvatar(backgroundColor: const Color(0xffffedc8), foregroundColor: const Color(0xff814c0a), child: Text('#${t.number}')),
            title: Text(t.alias), subtitle: const Text('Missed')),
          FilledButton.icon(onPressed: enabled ? () => rejoin(t, 'end') : null, icon: const Icon(Icons.playlist_add), label: const Text('Rejoin at end')),
          OutlinedButton.icon(onPressed: enabled ? () => rejoin(t, 'next') : null, icon: const Icon(Icons.skip_next), label: const Text('Recall next')),
          TextButton(onPressed: enabled ? () => cancel(t) : null, child: const Text('Cancel token')),
        ]))),

    ]);
  }
  Widget metric(String label, int count, IconData icon) => Card(child: Padding(padding: const EdgeInsets.all(15),
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Container(width: 36, height: 36, decoration: BoxDecoration(color: pale, borderRadius: BorderRadius.circular(11)), child: Icon(icon, color: teal, size: 21)), const SizedBox(height: 10),
      Text('$count', style: const TextStyle(fontSize: 31, fontWeight: FontWeight.w800, color: ink)),
      Text(label, style: const TextStyle(color: muted, fontSize: 13, fontWeight: FontWeight.w600)),
    ])));
  Widget tokenTile(QueueToken t, {Widget? trailing}) => Card(child: ListTile(
    contentPadding: const EdgeInsets.symmetric(horizontal: 15, vertical: 6),
    leading: CircleAvatar(backgroundColor: const Color(0xffe2f4ee), foregroundColor: teal, child: Text('${t.number}', style: const TextStyle(fontWeight: FontWeight.bold))),
    title: Text(t.alias, maxLines: 2, overflow: TextOverflow.ellipsis),
    subtitle: Align(alignment: Alignment.centerLeft,
      child: Container(margin: const EdgeInsets.only(top: 4), padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
        decoration: BoxDecoration(color: t.status == 'Cancelled' ? const Color(0xffffeded) : t.status == 'Missed' ? const Color(0xffffedc8) : pale, borderRadius: BorderRadius.circular(8)),
        child: Text(t.status, style: TextStyle(color: t.status == 'Cancelled' ? const Color(0xff9a3939) : t.status == 'Missed' ? const Color(0xff814c0a) : darkTeal,
          fontSize: 11, fontWeight: FontWeight.w600)))),
    trailing: trailing));
  Widget historyPage() => wrap([
    const Text('Today’s tokens', style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: ink)),
    const SizedBox(height: 12),
    if (tokens.isEmpty) const EmptyState(icon: Icons.history, title: 'No tokens today', detail: 'Today’s token activity will appear here.'),
    for (final token in ([...tokens]..sort((a,b) => b.number.compareTo(a.number)))) Padding(padding: const EdgeInsets.only(bottom: 8), child: tokenTile(token)),
  ]);
  Widget qrPage(Membership c) {
    final link = api.web('/book/${Uri.encodeComponent(c.id)}').toString();
    return wrap([
      const Text('Patient booking QR', style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: ink)),
      const SizedBox(height: 14),
      Card(child: Padding(padding: const EdgeInsets.all(20), child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(c.name, textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 20)),
          Text(c.doctor, textAlign: TextAlign.center),
          const SizedBox(height: 18),
          Center(child: QrImageView(data: link, size: 208, backgroundColor: Colors.white, padding: const EdgeInsets.all(10))),
          const SizedBox(height: 12), const Text('Scan to get a token', textAlign: TextAlign.center, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 18)),
          const SizedBox(height: 15),
          OutlinedButton.icon(onPressed: () async { await Clipboard.setData(ClipboardData(text: link)); if (mounted) toast(context, 'Booking link copied'); },
            icon: const Icon(Icons.copy), label: const Text('Copy booking link')),
          TextButton(onPressed: () => openWeb(context, api, '/book/${Uri.encodeComponent(c.id)}'), child: const Text('Open patient booking')),
        ]))),
    ]);
  }
  Widget morePage(Membership c) => wrap([
    const Text('Clinic details', style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: ink)),
    const SizedBox(height: 12),
    Card(child: Column(children: [
      ListTile(leading: const Icon(Icons.local_hospital_outlined), title: Text(c.name), subtitle: Text(c.doctor)),
      ListTile(leading: const Icon(Icons.schedule), title: const Text('Session hours'), subtitle: Text(c.timing.isEmpty ? 'Not set' : c.timing)),
      ListTile(leading: const Icon(Icons.badge_outlined), title: const Text('Role'), subtitle: Text(c.roleLabel)),
      if (c.isOwner) ListTile(leading: const Icon(Icons.credit_card), title: Text(c.plan), subtitle: Text('Expires: ${c.expiry}'),
        trailing: isIOSApp ? null : const Icon(Icons.open_in_new),
        onTap: isIOSApp ? null : () => openWeb(context, api, '/dashboard')),
      if (c.isOwner) ListTile(leading: const Icon(Icons.edit_outlined), title: const Text('Edit clinic details'), onTap: busy || error != null ? null : () async {
        try {
          final settings = await api.get('$base/settings');
          if (!mounted) return;
          final update = await showDialog<Json>(context: context, builder: (_) => ClinicSettingsDialog(clinic: c, settings: settings));
          if (update != null && mounted) await action(() => api.patch('$base/settings', update));
        } catch (e) { if (mounted) toast(context, message(e)); }
      }),
    ])),
    const SizedBox(height: 14),
    OutlinedButton.icon(onPressed: join, icon: const Icon(Icons.group_add_outlined), label: const Text('Join another clinic')),
    TextButton.icon(onPressed: widget.onSignOut, icon: const Icon(Icons.logout), label: const Text('Sign out')),
  ]);
}

Future<bool> confirm(BuildContext context, String title, String detail) async =>
  await showDialog<bool>(context: context, builder: (c) => AlertDialog(
    title: Text(title), content: Text(detail),
    actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Back')),
      FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Confirm'))])) ?? false;

class AliasDialog extends StatefulWidget {
  const AliasDialog({super.key});
  @override
  State<AliasDialog> createState() => _AliasDialogState();
}
class _AliasDialogState extends State<AliasDialog> {
  final controller = TextEditingController();
  @override
  void dispose() { controller.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) => AlertDialog(
    scrollable: true,
    title: const Text('Generate token'),
    content: Column(mainAxisSize: MainAxisSize.min, children: [
      const Text('No phone number or QR scan is required.'),
      const SizedBox(height: 12),
      TextField(controller: controller, maxLength: 50, decoration: const InputDecoration(labelText: 'Patient alias (optional)', hintText: 'Walk-in visitor')),
    ]),
    actions: [TextButton(onPressed: () => Navigator.pop(context), child: const Text('Back')),
      FilledButton(onPressed: () => Navigator.pop(context, controller.text.trim()), child: const Text('Generate'))]);
}

class TextEntryDialog extends StatefulWidget {
  const TextEntryDialog({super.key, required this.title, required this.label, required this.button, this.maxLength = 160, this.email = false});
  final String title, label, button;
  final int maxLength;
  final bool email;
  @override
  State<TextEntryDialog> createState() => _TextEntryDialogState();
}
class _TextEntryDialogState extends State<TextEntryDialog> {
  final controller = TextEditingController();
  final key = GlobalKey<FormState>();
  @override
  void dispose() { controller.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) => AlertDialog(scrollable: true, title: Text(widget.title),
    content: Form(key: key, child: TextFormField(controller: controller, autofocus: true,
      keyboardType: widget.email ? TextInputType.emailAddress : TextInputType.text,
      decoration: InputDecoration(labelText: widget.label), maxLength: widget.maxLength,
      validator: (v) => v == null || v.trim().isEmpty ? 'Required' : null)),
    actions: [TextButton(onPressed: () => Navigator.pop(context), child: const Text('Back')),
      FilledButton(onPressed: () { if (key.currentState!.validate()) Navigator.pop(context, controller.text.trim()); }, child: Text(widget.button))]);
}

class ClinicSettingsDialog extends StatefulWidget {
  const ClinicSettingsDialog({super.key, required this.clinic, required this.settings});
  final Membership clinic;
  final Json settings;
  @override
  State<ClinicSettingsDialog> createState() => _ClinicSettingsDialogState();
}
class _ClinicSettingsDialogState extends State<ClinicSettingsDialog> {
  late final name = TextEditingController(text: widget.clinic.name);
  late final doctor = TextEditingController(text: widget.clinic.doctor);
  late final Json hours = object(widget.settings['hours']);
  late String start = hours['start']?.toString() ?? '10:00';
  late String end = hours['end']?.toString() ?? '13:00';
  late String breakStart = hours['breakStart']?.toString() ?? '13:00';
  late String breakEnd = hours['breakEnd']?.toString() ?? '14:00';
  late bool hasBreak = hours['breakStart'] != null;
  late bool autoPause = widget.settings['configured'] == true ? hours['autoPause'] == true : true;
  late Set<int> weekdays = ((hours['weekdays'] as List?) ?? [0,1,2,3,4,5,6]).map((v) => (v as num).toInt()).toSet();
  final key = GlobalKey<FormState>();
  int mins(String v) => int.parse(v.substring(0,2))*60+int.parse(v.substring(3));
  @override
  void dispose() { name.dispose(); doctor.dispose(); super.dispose(); }
  Widget clock(String label,String value,ValueChanged<String> changed) => ListTile(
    contentPadding: EdgeInsets.zero, title: Text(label), trailing: Text(value),
    onTap: () async {
      final m = mins(value);
      final selected = await showTimePicker(context: context, initialTime: TimeOfDay(hour: m ~/ 60, minute: m % 60));
      if (selected != null && mounted) setState(() => changed('${selected.hour.toString().padLeft(2,'0')}:${selected.minute.toString().padLeft(2,'0')}'));
    });
  void save() {
    if (!key.currentState!.validate()) return;
    if (mins(end)<=mins(start)||weekdays.isEmpty||hasBreak&&(mins(breakStart)<mins(start)||mins(breakEnd)>mins(end)||mins(breakStart)>=mins(breakEnd)||(breakStart==start&&breakEnd==end))) {
      toast(context, 'Check the opening, closing and break times and working days.'); return;
    }
    Navigator.pop(context, {'name':name.text.trim(),'doctor':doctor.text.trim(),'duration':widget.clinic.duration,
      'hours':{'start':start,'end':end,'breakStart':hasBreak?breakStart:null,'breakEnd':hasBreak?breakEnd:null,
        'weekdays':weekdays.toList(),'autoPause':autoPause}});
  }
  @override
  Widget build(BuildContext context) => AlertDialog(scrollable: true, title: const Text('Clinic settings'),
    content: Form(key:key, child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
      for (final entry in [(name,'Clinic name'),(doctor,'Doctor name')])
        TextFormField(controller:entry.$1,maxLength:80,decoration:InputDecoration(labelText:entry.$2),validator:(v)=>v==null||v.trim().isEmpty?'Required':null),
      const Text('Clinic hours (IST)',style:TextStyle(fontWeight:FontWeight.bold)),
      clock('Opening time',start,(v)=>start=v),clock('Closing time',end,(v)=>end=v),
      SwitchListTile(contentPadding:EdgeInsets.zero,title:const Text('Clinic break'),value:hasBreak,onChanged:(v)=>setState(()=>hasBreak=v)),
      if(hasBreak)...[clock('Break starts',breakStart,(v)=>breakStart=v),clock('Break ends',breakEnd,(v)=>breakEnd=v)],
      const Text('Working days'),
      Wrap(spacing:4,children:[for(var i=0;i<7;i++) FilterChip(label:Text(['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][i]),selected:weekdays.contains(i),onSelected:(v)=>setState(()=>v?weekdays.add(i):weekdays.remove(i)))]),
      SwitchListTile(contentPadding:EdgeInsets.zero,title:const Text('Pause QR tokens when clinic is closed'),value:autoPause,onChanged:(v)=>setState(()=>autoPause=v)),
    ])),
    actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Back')),FilledButton(onPressed:save,child:const Text('Save'))]);
}

class UsersPage extends StatefulWidget {
  const UsersPage({super.key, required this.api, required this.membership, required this.enabled});
  final ClinicApi api;
  final Membership membership;
  final bool enabled;
  @override
  State<UsersPage> createState() => _UsersPageState();
}
class _UsersPageState extends State<UsersPage> {
  List<Json> staff = [];
  bool busy = false, loaded = false;
  String? error;
  String get base => widget.api.clinicPath(widget.membership.id);
  @override
  void initState() { super.initState(); unawaited(load()); }
  Future<void> load() async {
    if (busy || !mounted) return;
    setState(() { busy = true; error = null; });
    try {
      final response = await widget.api.get('$base/staff');
      if (response['staff'] is! List) throw const ApiException(502, 'Staff response is incomplete.');
      if (mounted) setState(() { staff = objects(response['staff']); loaded = true; });
    } catch (e) { if (mounted) setState(() => error = message(e)); }
    finally { if (mounted) setState(() => busy = false); }
  }
  Future<void> perform(String suffix, String email, {bool showCode = true}) async {
    if (busy || !widget.enabled) return;
    setState(() => busy = true);
    try {
      final result = await widget.api.post('$base/staff$suffix',
        {'email': email, if (suffix.isEmpty) 'role': 'reception'});
      if (!mounted) return;
      if (showCode) {
        final code = result['inviteCode']?.toString() ?? '';
        await showDialog<void>(context: context, builder: (c) => AlertDialog(
          scrollable: true,
          title: const Text('Receptionist invitation ready'),
          content: Column(mainAxisSize: MainAxisSize.min, children: [
            const Text('Share this code privately with the receptionist. It expires in 7 days.'),
            const SizedBox(height: 14), SelectableText(code, style: const TextStyle(fontWeight: FontWeight.bold)),
          ]),
          actions: [OutlinedButton.icon(onPressed: () async {
            await Clipboard.setData(ClipboardData(text: code));
            if (c.mounted) toast(c, 'Invitation code copied');
          }, icon: const Icon(Icons.copy), label: const Text('Copy')),
          FilledButton(onPressed: () => Navigator.pop(c), child: const Text('Done'))],
        ));
      } else { toast(context, 'Receptionist removed'); }
    } catch (e) { if (mounted) toast(context, message(e)); }
    finally {
      if (mounted) { setState(() => busy = false); await load(); }
    }
  }
  Future<void> add() async {
    final mail = await showDialog<String>(context: context, builder: (_) =>
      const TextEntryDialog(title: 'Add receptionist', label: 'Receptionist email', button: 'Create invitation', email: true));
    if (mail != null && mounted) await perform('', mail);
  }
  @override
  Widget build(BuildContext context) => RefreshIndicator(onRefresh: load,
    child: ListView(padding: const EdgeInsets.fromLTRB(18, 12, 18, 30), physics: const AlwaysScrollableScrollPhysics(), children: [
      const Text('User Management', style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: ink)),
      const SizedBox(height: 8),
      const Text('Receptionists can manage tokens and queue but not plans or users.'),
      const SizedBox(height: 16),
      FilledButton.icon(onPressed: busy || !widget.enabled ? null : add, icon: const Icon(Icons.person_add_alt_1), label: const Text('Add receptionist')),
      const SizedBox(height: 14),
      if (busy) const LinearProgressIndicator(),
      if (error != null) Text(error!),
      if (loaded && !busy && error == null && staff.isEmpty) const EmptyState(icon: Icons.people_outline, title: 'No staff yet', detail: 'Use Add receptionist to invite your first team member.'),
      for (final member in staff) Padding(padding: const EdgeInsets.only(bottom: 8),
        child: Card(child: Padding(padding: const EdgeInsets.all(14), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(member['email']?.toString() ?? '', style: const TextStyle(fontWeight: FontWeight.w700)),
          Text(member['role'] == 'clinic' ? 'Clinic / Doctor' : 'Receptionist · ${member['linked'] == 1 ? 'Active' : 'Pending'}'),
          if (member['role'] == 'reception') Wrap(spacing: 8, children: [
            if (member['linked'] != 1) TextButton(onPressed: busy || !widget.enabled ? null : () => perform('/invite', member['email'] as String), child: const Text('New invitation')),
            TextButton(onPressed: busy || !widget.enabled ? null : () async {
              if (await confirm(context, 'Remove receptionist?', 'This account will lose access to the clinic.') && mounted) {
                await perform('/remove', member['email'] as String, showCode: false);
              }
            }, child: const Text('Remove')),
          ]),
        ])))),
    ]));
}

class TrialExtensionDialog extends StatefulWidget {
  const TrialExtensionDialog({super.key});
  @override
  State<TrialExtensionDialog> createState() => _TrialExtensionDialogState();
}
class _TrialExtensionDialogState extends State<TrialExtensionDialog> {
  final reason = TextEditingController();
  @override
  void dispose() { reason.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) => AlertDialog(
    scrollable: true,
    title: const Text('Request trial extension'),
    content: Column(mainAxisSize: MainAxisSize.min, children: [
      const Text('Your clinic stays locked until the Super Admin approves the request.'),
      TextField(controller: reason, maxLength: 300, maxLines: 3,
        decoration: const InputDecoration(labelText: 'Reason (optional)')),
    ]),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
      FilledButton(onPressed: () => Navigator.pop(context, reason.text.trim()), child: const Text('Send request')),
    ],
  );
}


class AdvanceAppointmentsPage extends StatefulWidget {
  const AdvanceAppointmentsPage({super.key, required this.api, required this.membership});
  final ClinicApi api;
  final Membership membership;
  @override
  State<AdvanceAppointmentsPage> createState() => _AdvanceAppointmentsPageState();
}
class _AdvanceAppointmentsPageState extends State<AdvanceAppointmentsPage> {
  List<String> dates = [];
  List<Json> appointments = [];
  String? selected, error;
  bool busy = false;
  Timer? timer;
  String get base => widget.api.clinicPath(widget.membership.id);
  @override
  void initState() {
    super.initState();
    unawaited(load());
    timer = Timer.periodic(const Duration(seconds: 15), (_) => unawaited(load()));
  }
  @override
  void dispose() { timer?.cancel(); super.dispose(); }
  Future<void> load() async {
    if (busy || !mounted) return;
    setState(() => busy = true);
    try {
      final r = await widget.api.get('$base/appointments');
      final days = (r['dates'] as List).map((x) => x.toString()).toList();
      if (mounted) setState(() {
        dates = days; appointments = objects(r['appointments']);
        selected = dates.contains(selected) ? selected : dates.isEmpty ? null : dates.first;
        error = null;
      });
    } catch (e) { if (mounted) setState(() => error = message(e)); }
    finally { if (mounted) setState(() => busy = false); }
  }
  Future<void> action(Json a, String decision) async {
    if (busy) return;
    if (decision == 'cancel') {
      final ok = await showDialog<bool>(context: context, builder: (c) => AlertDialog(
        title: const Text('Cancel appointment?'),
        actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Keep')),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Cancel appointment'))],
      ));
      if (ok != true || !mounted || busy) return;
    }
    setState(() => busy = true);
    try {
      await widget.api.post('$base/appointments/${a['date']}/${a['id']}/$decision', {});
      if (mounted) toast(context, decision == 'check-in' ? 'Token #${a['tokenNumber']} checked in' : 'Appointment cancelled');
    } catch (e) { if (mounted) toast(context, message(e)); }
    finally { if (mounted) { setState(() => busy = false); await load(); } }
  }
  @override
  Widget build(BuildContext context) {
    final rows = appointments.where((a) => a['date'] == selected).toList();
    return Scaffold(appBar: AppBar(title: const Text('Advance appointments'), actions: [
      IconButton(onPressed: busy ? null : load, icon: const Icon(Icons.refresh), tooltip: 'Refresh')]),
      body: SafeArea(child: RefreshIndicator(onRefresh: load, child: ListView(
        physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.all(16), children: [
          if (busy && dates.isEmpty) const LinearProgressIndicator(),
          if (error != null) Text(error!, style: const TextStyle(color: Colors.red)),
          if (dates.isNotEmpty) Wrap(spacing: 8, runSpacing: 8, children: [
            for (final d in dates) ChoiceChip(label: Text(d == dates.first ? 'Today' : d),
              selected: d == selected, onSelected: (_) => setState(() => selected = d)),
          ]),
          const SizedBox(height: 12),
          if (dates.isNotEmpty && rows.isEmpty) const Text('No appointments for this date.'),
          for (final a in rows) Card(child: Padding(padding: const EdgeInsets.all(14), child:
            Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('#${a['tokenNumber']} · ${a['time']}', style: const TextStyle(fontSize: 20,fontWeight: FontWeight.w800)),
              Text('${a['name']} · ${a['status']}'),
              if (a['status'] == 'Confirmed') Wrap(spacing: 8, children: [
                if (selected == dates.first) FilledButton(onPressed: busy ? null : () => action(a,'check-in'), child: const Text('Check in')),
                TextButton(onPressed: busy ? null : () => action(a,'cancel'), child: const Text('Cancel')),
              ]),
            ]))),
        ],
      ))));
  }
}
