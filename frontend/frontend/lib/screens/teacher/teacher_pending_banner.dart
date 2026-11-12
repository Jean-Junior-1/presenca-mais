import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

import '../../core/constants/api_config.dart';
import 'analise_faltas_screen.dart';

class TeacherPendingBanner extends StatefulWidget {
  const TeacherPendingBanner({super.key});

  @override
  State<TeacherPendingBanner> createState() => _TeacherPendingBannerState();
}

class _TeacherPendingBannerState extends State<TeacherPendingBanner> {
  int _pendentes = 0;

  @override
  void initState() {
    super.initState();
    _carregarContagem();
  }

  Future<void> _carregarContagem() async {
    try {
      final response = await http.get(
        Uri.parse('$apiBaseUrl/teacher/certificates/pending-count'),
      );
      if (!mounted) return;
      if (response.statusCode == 200) {
        setState(() => _pendentes = jsonDecode(response.body)['count'] as int);
      }
    } catch (_) {
      // Sem servidor, o aviso simplesmente não aparece
    }
  }

  Future<void> _abrir() async {
    await Navigator.push(
      context,
      MaterialPageRoute(builder: (_) => const AnaliseFaltasScreen()),
    );
    _carregarContagem();
  }

  @override
  Widget build(BuildContext context) {
    if (_pendentes == 0) return const SizedBox.shrink();

    final texto = _pendentes == 1
        ? 'Você tem 1 nova justificativa para analisar'
        : 'Você tem $_pendentes novas justificativas para analisar';

    return Material(
      color: Colors.orange.shade50,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: _abrir,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          decoration: BoxDecoration(
            border: Border.all(color: Colors.orange.shade300),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Row(
            children: [
              const Icon(Icons.notifications_active, color: Colors.orange),
              const SizedBox(width: 12),
              Expanded(
                child: Text(texto,
                    style: const TextStyle(fontWeight: FontWeight.w600)),
              ),
              Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(
                  color: Colors.red,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Text(
                  '$_pendentes',
                  style: const TextStyle(
                      color: Colors.white,
                      fontSize: 12,
                      fontWeight: FontWeight.bold),
                ),
              ),
              const Icon(Icons.chevron_right),
            ],
          ),
        ),
      ),
    );
  }
}