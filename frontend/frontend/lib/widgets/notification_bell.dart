import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

import '../core/constants/api_config.dart';
import '../core/constants/app_colors.dart';
import '../screens/student/medical_certificate_screen.dart';

String _texto(dynamic valor, [String padrao = '']) => valor?.toString() ?? padrao;

String _formatarData(dynamic iso) {
  final texto = _texto(iso);
  if (texto.length < 10) return '';
  final p = texto.substring(0, 10).split('-');
  if (p.length != 3) return '';
  return '${p[2]}/${p[1]}/${p[0]}';
}

class NotificationBell extends StatefulWidget {
  final int studentId;

  const NotificationBell({super.key, required this.studentId});

  @override
  State<NotificationBell> createState() => _NotificationBellState();
}

class _NotificationBellState extends State<NotificationBell> {
  List<Map<String, dynamic>> _notificacoes = [];

  int get _naoLidas => _notificacoes.where((n) => n['is_read'] != true).length;

  @override
  void initState() {
    super.initState();
    _carregar();
  }

  Future<void> _carregar() async {
    try {
      final response = await http.get(
        Uri.parse('$apiBaseUrl/student/${widget.studentId}/notifications'),
      );
      if (!mounted) return;
      if (response.statusCode == 200) {
        final lista = jsonDecode(response.body) as List;
        setState(() {
          _notificacoes = lista
              .map((e) => Map<String, dynamic>.from(e as Map))
              .toList();
        });
      }
    } catch (_) {
      // Sem servidor, o sininho fica sem contador
    }
  }

  Future<void> _marcarComoLida(Map<String, dynamic> n) async {
    if (n['is_read'] == true) return;
    try {
      await http.patch(Uri.parse('$apiBaseUrl/notifications/${_texto(n['id'])}/read'));
    } catch (_) {}
  }

  Future<void> _tocarNotificacao(Map<String, dynamic> n) async {
    await _marcarComoLida(n);
    if (!mounted) return;

    if (n['can_resubmit'] == true) {
      final classId = _texto(n['class_id']);
      await Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => MedicalCertificateScreen(
            studentId: widget.studentId,
            turma: {
              'id': int.tryParse(classId) ?? classId,
              'materia': _texto(n['materia'], 'Disciplina'),
              'turma': _texto(n['turma']),
            },
            parentId: int.tryParse(_texto(n['certificate_id'])),
            initialReason: _texto(n['reason']),
            feedback: n['teacher_feedback']?.toString(),
          ),
        ),
      );
    }
    _carregar();
  }

  Future<void> _abrirLista() async {
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (sheetContext) {
        return SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxHeight: MediaQuery.of(context).size.height * 0.7,
            ),
            child: _notificacoes.isEmpty
                ? const Padding(
                    padding: EdgeInsets.all(40),
                    child: Center(child: Text('Nenhuma notificação.')),
                  )
                : ListView.separated(
                    shrinkWrap: true,
                    padding: const EdgeInsets.all(16),
                    itemCount: _notificacoes.length,
                    separatorBuilder: (_, __) => const Divider(),
                    itemBuilder: (_, i) {
                      final n = _notificacoes[i];
                      final recusada = _texto(n['certificate_status']) == 'Recusado';
                      final lida = n['is_read'] == true;
                      return ListTile(
                        leading: Icon(
                          recusada ? Icons.cancel_outlined : Icons.check_circle_outline,
                          color: recusada ? Colors.red : Colors.green,
                        ),
                        title: Text(
                          _texto(n['message']),
                          style: TextStyle(
                            fontWeight: lida ? FontWeight.normal : FontWeight.bold,
                          ),
                        ),
                        subtitle: Text(_formatarData(n['created_at'])),
                        trailing: n['can_resubmit'] == true
                            ? const Icon(Icons.edit_document, color: AppColors.primary)
                            : null,
                        onTap: () {
                          Navigator.pop(sheetContext);
                          _tocarNotificacao(n);
                        },
                      );
                    },
                  ),
          ),
        );
      },
    );
    _carregar();
  }

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: 'Notificações',
      onPressed: _abrirLista,
      icon: Stack(
        clipBehavior: Clip.none,
        children: [
          const Icon(Icons.notifications_none, color: Colors.white),
          if (_naoLidas > 0)
            Positioned(
              right: -4,
              top: -4,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                decoration: BoxDecoration(
                  color: Colors.red,
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Text(
                  '$_naoLidas',
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 10,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}