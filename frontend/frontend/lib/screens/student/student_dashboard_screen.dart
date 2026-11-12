import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:mobile_scanner/mobile_scanner.dart';

import '../../core/constants/api_config.dart';
import '../../widgets/notification_bell.dart';
import 'medical_certificate_screen.dart';

class StudentDashboardScreen extends StatefulWidget {
  final int studentId;

  const StudentDashboardScreen({super.key, this.studentId = 1});

  @override
  State<StudentDashboardScreen> createState() => _StudentDashboardScreenState();
}

class _StudentDashboardScreenState extends State<StudentDashboardScreen> {
  // Limite provisório, até o professor poder configurar por turma
  static const int _limiteFaltasPadrao = 5;

  List<Map<String, dynamic>> _turmas = [];
  bool _carregando = true;
  bool _enviando = false;

  @override
  void initState() {
    super.initState();
    _carregar();
  }

  void _mensagem(String texto, {bool erro = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(texto),
        backgroundColor: erro ? Colors.red : Colors.green,
      ),
    );
  }

  // ==========================================
  // CARREGAR TURMAS E FALTAS
  // ==========================================
  Future<void> _carregar() async {
    setState(() => _carregando = true);
    try {
      final respTurmas = await http.get(Uri.parse('$apiBaseUrl/classes'));
      if (!mounted) return;
      if (respTurmas.statusCode != 200) {
        setState(() => _carregando = false);
        return;
      }

      final todas = (jsonDecode(respTurmas.body) as List)
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();

      // Só as turmas em que o aluno está matriculado aparecem aqui
      final faltas = <int, int>{};
      final respFaltas = await http.get(
        Uri.parse('$apiBaseUrl/student/${widget.studentId}/absences'),
      );
      if (respFaltas.statusCode == 200) {
        for (final f in jsonDecode(respFaltas.body) as List) {
          faltas[(f['class_id'] as num).toInt()] =
              (f['absences'] as num).toInt();
        }
      }

      for (final t in todas) {
        final id = (t['id'] as num).toInt();
        t['matriculado'] = faltas.containsKey(id);
        t['absences'] = faltas[id] ?? 0;
      }

      // Turmas matriculadas primeiro
      todas.sort((a, b) {
        final ma = a['matriculado'] == true ? 0 : 1;
        final mb = b['matriculado'] == true ? 0 : 1;
        return ma.compareTo(mb);
      });

      if (!mounted) return;
      setState(() {
        _turmas = todas;
        _carregando = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _carregando = false);
      _mensagem('Não foi possível carregar os dados.', erro: true);
    }
  }

  // ==========================================
  // ENVIO GENÉRICO AO SERVIDOR
  // ==========================================
  Future<void> _enviar(String caminho, Map<String, dynamic> corpo) async {
    if (_enviando) return;
    setState(() => _enviando = true);
    try {
      final r = await http.post(
        Uri.parse('$apiBaseUrl$caminho'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode(corpo),
      );
      if (!mounted) return;

      Map<String, dynamic> dados = {};
      try {
        dados = jsonDecode(r.body) as Map<String, dynamic>;
      } catch (_) {}

      if (r.statusCode == 200 || r.statusCode == 201) {
        _mensagem(dados['message']?.toString() ?? 'Registrado com sucesso!');
        await _carregar();
      } else {
        _mensagem(dados['error']?.toString() ?? 'Erro ao registrar.',
            erro: true);
      }
    } catch (_) {
      if (!mounted) return;
      _mensagem('Sem ligação ao servidor. Tente de novo.', erro: true);
    } finally {
      if (mounted) setState(() => _enviando = false);
    }
  }

  // ==========================================
  // LEITOR DE QR CODE (entrada ou saída)
  // ==========================================
  void _abrirLeitor() {
    bool lido = false;
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: const Text(
          'Ler QR Code da aula',
          style: TextStyle(color: Colors.blue),
        ),
        content: SizedBox(
          width: 300,
          height: 300,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(12),
            child: MobileScanner(
              onDetect: (capture) {
                if (lido) return;
                for (final b in capture.barcodes) {
                  final valor = b.rawValue;
                  if (valor != null && valor.isNotEmpty) {
                    lido = true;
                    Navigator.pop(ctx);
                    _enviar('/student/check-in', {
                      'student_id': widget.studentId,
                      'token': valor,
                    });
                    break;
                  }
                }
              },
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar', style: TextStyle(color: Colors.grey)),
          ),
        ],
      ),
    );
  }

  // ==========================================
  // CÓDIGO DA AULA (para quem chegou atrasado)
  // ==========================================
  Future<void> _digitarCodigo(Map<String, dynamic> turma) async {
    final controller = TextEditingController();
    final codigo = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Código da aula'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Use o código passado pelo professor se chegou atrasado. '
              'Sua entrada será registrada como atraso.',
              style: TextStyle(fontSize: 13),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: controller,
              autofocus: true,
              decoration: const InputDecoration(
                hintText: 'Digite o código',
                border: OutlineInputBorder(),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar'),
          ),
                    ElevatedButton(
            onPressed: () => Navigator.pop(ctx, controller.text.trim()),
            child: const Text('Registrar entrada'),
          ),
        ],
      ),
    );

    if (codigo == null || codigo.isEmpty) return;
    await _enviar('/student/check-in-manual', {
      'student_id': widget.studentId,
      'class_id': turma['id'],
      'codigo': codigo,
    });
  }

  void _abrirAtestado(Map<String, dynamic> turma) {
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => MedicalCertificateScreen(
          studentId: widget.studentId,
          turma: turma,
        ),
      ),
    );
  }

  // ==========================================
  // INTERFACE
  // ==========================================
  Widget _botaoLerQr() {
    return SizedBox(
      width: double.infinity,
      height: 52,
      child: ElevatedButton.icon(
        onPressed: _enviando ? null : _abrirLeitor,
        icon: const Icon(Icons.qr_code_scanner),
        label: const Text('Ler QR Code da aula (entrada ou saída)'),
        style: ElevatedButton.styleFrom(
          backgroundColor: Colors.green,
          foregroundColor: Colors.white,
        ),
      ),
    );
  }

  Widget _cartaoAjuda() {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.blue.shade50,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Colors.blue.shade100),
      ),
      child: const Text(
        'Aponte a câmera para o QR Code do professor. O QR muda a cada 15 s. '
        'Se chegou depois de 15 min, use o botão "Código da aula" na sua turma. '
        'Faltas são aulas encerradas sem registro de presença.',
        style: TextStyle(fontSize: 13, color: Colors.black87),
      ),
    );
  }

  Widget _cartaoTurma(Map<String, dynamic> turma) {
    final matriculado = turma['matriculado'] == true;
    final faltas = (turma['absences'] as num?)?.toInt() ?? 0;
    final limite =
        (turma['max_faltas'] as num?)?.toInt() ?? _limiteFaltasPadrao;
    final reprovado = matriculado && faltas >= limite;

    return Card(
      margin: const EdgeInsets.only(bottom: 16),
      elevation: 1,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: Colors.grey.shade200),
      ),
      color: Colors.white,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Expanded(
                  child: Text(
                    turma['materia']?.toString() ?? '',
                    style: const TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ),
                if (matriculado)
                  Chip(
                    label: Text(
                      '$faltas/$limite faltas',
                      style: TextStyle(
                        color: reprovado ? Colors.red : Colors.green,
                      ),
                    ),
                    backgroundColor:
                        reprovado ? Colors.red.shade50 : Colors.green.shade50,
                  ),
              ],
            ),
            const SizedBox(height: 4),
            Text(
              turma['turma']?.toString() ?? '',
              style: TextStyle(color: Colors.grey.shade600),
            ),
            if (reprovado) ...[
              const SizedBox(height: 12),
              const Text(
                'Reprovado por falta nesta matéria. '
                'Envie uma justificativa para não ser reprovado.',
                style: TextStyle(
                  color: Colors.red,
                  fontSize: 12,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ],
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              alignment: WrapAlignment.end,
              children: matriculado
                  ? [
                      OutlinedButton.icon(
                        onPressed: _enviando ? null : () => _digitarCodigo(turma),
                        icon: const Icon(Icons.pin_outlined, size: 16),
                        label: const Text('Código da aula'),
                      ),
                      OutlinedButton.icon(
                        onPressed: () => _abrirAtestado(turma),
                        icon: const Icon(Icons.upload_file, size: 16),
                        label: const Text('Enviar Atestado'),
                      ),
                    ]
                  : [
                      ElevatedButton(
                        onPressed: _enviando
                            ? null
                            : () => _enviar('/student/enroll', {
                                  'student_id': widget.studentId,
                                  'class_id': turma['id'],
                                }),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: Colors.blue,
                          foregroundColor: Colors.white,
                        ),
                        child: const Text('Matricular'),
                      ),
                    ],
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.grey.shade50,
      appBar: AppBar(
        leading: NotificationBell(studentId: widget.studentId),
        title: const Text('Painel do Aluno - Presença+'),
        backgroundColor: Colors.blue,
        foregroundColor: Colors.white,
        elevation: 0,
        actions: [
          IconButton(
            tooltip: 'Atualizar',
            icon: const Icon(Icons.refresh),
            onPressed: _carregando ? null : _carregar,
          ),
        ],
      ),
      body: _carregando
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.all(20),
              children: [
                _botaoLerQr(),
                const SizedBox(height: 12),
                _cartaoAjuda(),
                const SizedBox(height: 24),
                const Text(
                  'Minhas Turmas e Controlo de Presença',
                  style: TextStyle(
                    fontSize: 18,
                    fontWeight: FontWeight.bold,
                    color: Colors.black87,
                  ),
                ),
                const SizedBox(height: 12),
                if (_turmas.isEmpty)
                  const Text('Nenhuma turma disponível no momento.')
                else
                  ..._turmas.map(_cartaoTurma),
              ],
            ),
    );
  }
}
