import '../../widgets/notification_bell.dart';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'dart:convert';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'medical_certificate_screen.dart';

class StudentDashboardScreen extends StatefulWidget {
  final int studentId;

  const StudentDashboardScreen({
    super.key,
    this.studentId = 1,
  });

  @override
  State<StudentDashboardScreen> createState() =>
      _StudentDashboardScreenState();
}

class _StudentDashboardScreenState extends State<StudentDashboardScreen> {
  final String _baseUrl = 'https://presenca-mais-s44m.onrender.com/api';

  List<dynamic> _turmasDisponiveis = [];
  bool _isLoading = true;

  @override
  void initState() {
    super.initState();
    _carregarDadosAluno();
  }

  // ==========================================
  // CARREGAR TURMAS
  // ==========================================

  Future<void> _carregarDadosAluno() async {
    setState(() => _isLoading = true);

    try {
      final responseTurmas = await http.get(Uri.parse('$_baseUrl/classes'));
      if (!mounted) return;

      if (responseTurmas.statusCode != 200) {
        setState(() => _isLoading = false);
        return;
      }

      final todas = (jsonDecode(responseTurmas.body) as List)
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();

      final mapaFaltas = <int, int>{};
      final responseFaltas = await http.get(
        Uri.parse('$_baseUrl/student/${widget.studentId}/absences'),
      );
      if (responseFaltas.statusCode == 200) {
        for (final f in jsonDecode(responseFaltas.body) as List) {
          mapaFaltas[(f['class_id'] as num).toInt()] =
              (f['absences'] as num).toInt();
        }
      }

      for (final turma in todas) {
        turma['absences'] = mapaFaltas[(turma['id'] as num).toInt()] ?? 0;
      }

      if (!mounted) return;
      setState(() {
        _turmasDisponiveis = todas;
        _isLoading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _isLoading = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Erro ao carregar dados: $e'),
          backgroundColor: Colors.red,
        ),
      );
    }
  }
  // ==========================================
  // MATRICULAR EM UMA TURMA
  // ==========================================

  Future<void> _matricularTurma(int classId) async {
    try {
      final response = await http.post(
        Uri.parse('$_baseUrl/student/enroll'),
        headers: {
          'Content-Type': 'application/json',
        },
        body: jsonEncode({
          'student_id': widget.studentId,
          'class_id': classId,
        }),
      );

      if (!mounted) return;

      if (response.statusCode == 201) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('MatrÃ­cula efetuada com sucesso!'),
            backgroundColor: Colors.green,
          ),
        );

        _carregarDadosAluno();
      } else {
        final data = jsonDecode(response.body);

        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              data['error'] ?? 'Erro ao matricular.',
            ),
            backgroundColor: Colors.orange,
          ),
        );
      }
    } catch (e) {
      if (!mounted) return;

      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Erro de conexÃ£o: $e'),
          backgroundColor: Colors.red,
        ),
      );
    }
  }

  // ==========================================
  // ENVIAR PRESENÃ‡A AO BACKEND
  // ==========================================

  Future<void> _enviarPresencaBackend(
    int classId,
    String qrData,
  ) async {
    try {
      final response = await http.post(
        Uri.parse('$_baseUrl/student/attendance'),
        headers: {
          'Content-Type': 'application/json',
        },
        body: jsonEncode({
          'student_id': widget.studentId,
          'class_id': classId,
          'qr_data': qrData,
        }),
      );

      if (!mounted) return;

      if (response.statusCode == 201) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'PresenÃ§a validada com sucesso! Falta evitada. ðŸŽ‰',
            ),
            backgroundColor: Colors.green,
          ),
        );

        _carregarDadosAluno();
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Erro ao validar presenÃ§a no servidor.',
            ),
            backgroundColor: Colors.red,
          ),
        );
      }
    } catch (e) {
      if (!mounted) return;

      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Erro de conexÃ£o: $e'),
          backgroundColor: Colors.red,
        ),
      );
    }
  }

  // ==========================================
  // LEITOR DE QR CODE
  // ==========================================

  void _abrirLeitorQrCode(
    BuildContext context,
    int classId,
  ) {
    showDialog(
      context: context,
      builder: (context) {
        return AlertDialog(
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(16),
          ),
          title: const Text(
            'Ler QR Code da Aula',
            style: TextStyle(color: Colors.blue),
          ),
          content: SizedBox(
            width: 300,
            height: 300,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(12),
              child: MobileScanner(
                onDetect: (capture) {
                  final List<Barcode> barcodes =
                      capture.barcodes;

                  for (final barcode in barcodes) {
                    if (barcode.rawValue != null) {
                      Navigator.pop(context);

                      _enviarPresencaBackend(
                        classId,
                        barcode.rawValue!,
                      );

                      break;
                    }
                  }
                },
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: const Text(
                'Cancelar',
                style: TextStyle(color: Colors.grey),
              ),
            ),
          ],
        );
      },
    );
  }

  // ==========================================
  // ABRIR NOVA TELA DE ATESTADO
  // ==========================================

  void _abrirTelaAtestado(Map<String, dynamic> turma) {
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (context) => MedicalCertificateScreen(
          studentId: widget.studentId,
          turma: turma,
        ),
      ),
    );
  }

  // ==========================================
  // INTERFACE DO ALUNO
  // ==========================================

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.grey.shade50,

      appBar: AppBar(
        leading: NotificationBell(studentId: widget.studentId),
        title: const Text(
          'Painel do Aluno - PresenÃ§a+',
        ),
        backgroundColor: Colors.blue,
        foregroundColor: Colors.white,
        elevation: 0,
      ),

      body: _isLoading
          ? const Center(
              child: CircularProgressIndicator(),
            )
          : SingleChildScrollView(
              padding: const EdgeInsets.all(20.0),

              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,

                children: [

                  // AVISO DE REPROVAÃ‡ÃƒO

                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(16),

                    decoration: BoxDecoration(
                      color: Colors.orange.shade50,
                      borderRadius: BorderRadius.circular(16),
                      border: Border.all(
                        color: Colors.orange.shade200,
                      ),
                    ),

                    child: Row(
                      children: const [
                        Icon(
                          Icons.warning_amber_rounded,
                          color: Colors.orange,
                          size: 36,
                        ),

                        SizedBox(width: 16),

                        Expanded(
                          child: Column(
                            crossAxisAlignment:
                                CrossAxisAlignment.start,

                            children: [
                              Text(
                                'AtenÃ§Ã£o ao Risco de ReprovaÃ§Ã£o',
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  color: Colors.orangeAccent,
                                  fontSize: 16,
                                ),
                              ),

                              SizedBox(height: 4),

                              Text(
                                'As faltas sÃ³ sÃ£o contabilizadas se nÃ£o validar o QR Code da aula.',
                                style: TextStyle(
                                  fontSize: 13,
                                  color: Colors.black87,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),

                  const SizedBox(height: 24),

                  // TÃTULO DAS TURMAS

                  const Text(
                    'Minhas Turmas e Controlo de PresenÃ§a',
                    style: TextStyle(
                      fontSize: 18,
                      fontWeight: FontWeight.bold,
                      color: Colors.black87,
                    ),
                  ),

                  const SizedBox(height: 12),

                  // LISTA DE TURMAS

                  _turmasDisponiveis.isEmpty
                      ? const Text(
                          'Nenhuma turma disponÃ­vel no momento.',
                        )
                      : ListView.builder(
                          shrinkWrap: true,
                          physics:
                              const NeverScrollableScrollPhysics(),

                          itemCount: _turmasDisponiveis.length,

                          itemBuilder: (context, index) {
                            final turma =
                                _turmasDisponiveis[index];

                            int faltas =
                                turma['absences'] ?? 0;

                            bool emRisco = faltas >= 5;

                            return Card(
                              margin: const EdgeInsets.only(
                                bottom: 16,
                              ),

                              elevation: 1,

                              shape: RoundedRectangleBorder(
                                borderRadius:
                                    BorderRadius.circular(16),

                                side: BorderSide(
                                  color: Colors.grey.shade200,
                                ),
                              ),

                              color: Colors.white,

                              child: Padding(
                                padding:
                                    const EdgeInsets.all(16.0),

                                child: Column(
                                  crossAxisAlignment:
                                      CrossAxisAlignment.start,

                                  children: [

                                    // NOME DA MATÃ‰RIA

                                    Row(
                                      mainAxisAlignment:
                                          MainAxisAlignment
                                              .spaceBetween,

                                      children: [
                                        Text(
                                          turma['materia'] ?? '',

                                          style: const TextStyle(
                                            fontSize: 16,
                                            fontWeight:
                                                FontWeight.bold,
                                          ),
                                        ),

                                        Chip(
                                          label: Text(
                                            '$faltas Faltas',

                                            style: TextStyle(
                                              color: emRisco
                                                  ? Colors.red
                                                  : Colors.green,
                                            ),
                                          ),

                                          backgroundColor:
                                              emRisco
                                                  ? Colors.red.shade50
                                                  : Colors.green.shade50,
                                        ),
                                      ],
                                    ),

                                    const SizedBox(height: 4),

                                    // IDENTIFICAÃ‡ÃƒO DA TURMA

                                    Text(
                                      turma['turma'] ?? '',

                                      style: TextStyle(
                                        color: Colors.grey.shade600,
                                      ),
                                    ),

                                    const SizedBox(height: 12),

                                    // ALERTA DE FALTAS

                                    if (emRisco)
                                      const Text(
                                        'âš ï¸ Em risco de reprovaÃ§Ã£o por falta!',

                                        style: TextStyle(
                                          color: Colors.red,
                                          fontSize: 12,
                                          fontWeight: FontWeight.bold,
                                        ),
                                      ),

                                    const SizedBox(height: 12),

                                    // BOTÃ•ES

                                    Wrap(
                                      spacing: 8,
                                      runSpacing: 8,
                                      alignment: WrapAlignment.end,

                                      children: [

                                        // LER QR CODE

                                        ElevatedButton.icon(
                                          onPressed: () {
                                            _abrirLeitorQrCode(
                                              context,
                                              turma['id'],
                                            );
                                          },

                                          icon: const Icon(
                                            Icons.qr_code_scanner,
                                            size: 16,
                                          ),

                                          label: const Text(
                                            'Ler QR Code',
                                          ),

                                          style:
                                              ElevatedButton.styleFrom(
                                            backgroundColor:
                                                Colors.green,
                                            foregroundColor:
                                                Colors.white,
                                          ),
                                        ),

                                        // NOVA TELA DE ATESTADO

                                        OutlinedButton.icon(
                                          onPressed: () {
                                            _abrirTelaAtestado(
                                              Map<String, dynamic>.from(
                                                turma,
                                              ),
                                            );
                                          },

                                          icon: const Icon(
                                            Icons.upload_file,
                                            size: 16,
                                          ),

                                          label: const Text(
                                            'Enviar Atestado',
                                          ),
                                        ),

                                        // MATRICULAR

                                        ElevatedButton(
                                          onPressed: () {
                                            _matricularTurma(
                                              turma['id'],
                                            );
                                          },

                                          style:
                                              ElevatedButton.styleFrom(
                                            backgroundColor:
                                                Colors.blue,
                                          ),

                                          child: const Text(
                                            'Matricular',
                                          ),
                                        ),
                                      ],
                                    ),
                                  ],
                                ),
                              ),
                            );
                          },
                        ),
                ],
              ),
            ),
    );
  }
}
