
import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

import '../../core/constants/app_colors.dart';

class MedicalCertificateScreen extends StatefulWidget {
  final int studentId;
  final Map<String, dynamic> turma;
  final int? parentId;
  final String? initialReason;
  final String? feedback;

  const MedicalCertificateScreen({
    super.key,
    required this.studentId,
    required this.turma,
    this.parentId,
    this.initialReason,
    this.feedback,
  });

  @override
  State<MedicalCertificateScreen> createState() =>
      _MedicalCertificateScreenState();
}

class _MedicalCertificateScreenState
    extends State<MedicalCertificateScreen> {
  final _formKey = GlobalKey<FormState>();
  final _motivoController = TextEditingController();

  final String _baseUrl = 'https://presenca-mais-s44m.onrender.com/api';

  static const int _maxBytes = 5 * 1024 * 1024;

  PlatformFile? _arquivo;
  Set<String> _datasDisponiveis = {};
  DateTime? _dataSelecionada;

  bool _carregandoDatas = true;
  bool _enviando = false;
  String? _erroDatas;

  @override
  void initState() {
    super.initState();

    if (widget.initialReason != null) {
      _motivoController.text = widget.initialReason!;
    }

    _carregarDatas();
  }

  @override
  void dispose() {
    _motivoController.dispose();
    super.dispose();
  }

  // ---------- Utilitários de data ----------

  String _formatar(DateTime data) {
    final ano = data.year.toString().padLeft(4, '0');
    final mes = data.month.toString().padLeft(2, '0');
    final dia = data.day.toString().padLeft(2, '0');

    return '$ano-$mes-$dia';
  }

  String _normalizarData(dynamic valor) {
    final texto = valor.toString();

    if (texto.length >= 10) {
      return texto.substring(0, 10);
    }

    return texto;
  }

  DateTime _interpretar(String texto) {
    final data = texto.split('-');

    return DateTime(
      int.parse(data[0]),
      int.parse(data[1]),
      int.parse(data[2]),
    );
  }

  String _mimeType(String? extensao) {
    switch ((extensao ?? '').toLowerCase()) {
      case 'pdf':
        return 'application/pdf';
      case 'png':
        return 'image/png';
      case 'jpg':
      case 'jpeg':
        return 'image/jpeg';
      default:
        return 'application/octet-stream';
    }
  }

  void _mostrarMensagem(String mensagem, {bool erro = false}) {
    if (!mounted) return;

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(mensagem),
        backgroundColor: erro ? Colors.red : Colors.green,
      ),
    );
  }

  // ---------- Carregar datas das aulas ----------

  Future<void> _carregarDatas() async {
    try {
      final classId = widget.turma['id'];

      final response = await http.get(
        Uri.parse(
          '$_baseUrl/student/class-dates'
          '?student_id=${widget.studentId}'
          '&class_id=$classId',
        ),
      );

      if (!mounted) return;

      if (response.statusCode == 200) {
        final List<dynamic> lista = jsonDecode(response.body);

        final datas = lista
            .map((item) => _normalizarData(item['session_date']))
            .toSet();

        setState(() {
          _datasDisponiveis = datas;
          _carregandoDatas = false;
          _erroDatas = null;
        });
      } else {
        String mensagem = 'Erro ao carregar datas das aulas.';

        try {
          final data = jsonDecode(response.body);
          mensagem = data['error'] ?? mensagem;
        } catch (_) {}

        setState(() {
          _erroDatas = mensagem;
          _carregandoDatas = false;
        });
      }
    } catch (e) {
      if (!mounted) return;

      setState(() {
        _erroDatas = 'Não foi possível conectar ao servidor.';
        _carregandoDatas = false;
      });
    }
  }

  // ---------- Selecionar atestado ----------

  Future<void> _escolherArquivo() async {
    try {
      final result = await FilePicker.pickFiles(
        type: FileType.custom,
        allowedExtensions: ['pdf', 'jpg', 'jpeg', 'png'],
        allowMultiple: false,
        withData: true,
      );

      if (result == null || result.files.isEmpty) return;

      final file = result.files.single;

      if (file.size > _maxBytes) {
        _mostrarMensagem(
          'O arquivo deve ter no máximo 5 MB.',
          erro: true,
        );
        return;
      }

      if (file.bytes == null) {
        _mostrarMensagem(
          'Não foi possível ler o arquivo selecionado.',
          erro: true,
        );
        return;
      }

      if (!mounted) return;

      setState(() {
        _arquivo = file;
      });
    } catch (e) {
      _mostrarMensagem(
        'Erro ao selecionar o arquivo.',
        erro: true,
      );
    }
  }

  // ---------- Selecionar data do ocorrido ----------

  Future<void> _escolherData() async {
    if (_datasDisponiveis.isEmpty) return;

    final datas = _datasDisponiveis.map(_interpretar).toList()
      ..sort();

    final primeira = datas.first;
    final ultima = datas.last;

    final escolhida = await showDatePicker(
      context: context,
      initialDate: _dataSelecionada ?? ultima,
      firstDate: primeira,
      lastDate: ultima,
      helpText: 'Data do ocorrido',
      selectableDayPredicate: (dia) {
        return _datasDisponiveis.contains(_formatar(dia));
      },
    );

    if (escolhida != null && mounted) {
      setState(() {
        _dataSelecionada = escolhida;
      });
    }
  }

  // ---------- Enviar atestado ----------

  Future<void> _enviar() async {
    if (!_formKey.currentState!.validate()) return;

    if (_arquivo == null || _arquivo!.bytes == null) {
      _mostrarMensagem(
        'Anexe o atestado em PDF, JPG ou PNG.',
        erro: true,
      );
      return;
    }

    if (_dataSelecionada == null) {
      _mostrarMensagem(
        'Selecione a data do ocorrido.',
        erro: true,
      );
      return;
    }

    setState(() {
      _enviando = true;
    });

    try {
      final response = await http.post(
        Uri.parse('$_baseUrl/student/certificate'),
        headers: {
          'Content-Type': 'application/json',
        },
        body: jsonEncode({
          'student_id': widget.studentId,
          'class_id': widget.turma['id'],
          'reason': _motivoController.text.trim(),
          'session_date': _formatar(_dataSelecionada!),
          'file_name': _arquivo!.name,
          'file_type': _mimeType(_arquivo!.extension),
          'file_data': base64Encode(_arquivo!.bytes!),
          'parent_id': widget.parentId,
        }),
      );

      if (!mounted) return;

      if (response.statusCode == 201) {
        _mostrarMensagem(
          widget.parentId == null
              ? 'Atestado enviado com sucesso!'
              : 'Justificativa reenviada com sucesso!',
        );

        Navigator.pop(context);
      } else {
        String mensagem = 'Erro ao enviar atestado.';

        try {
          final data = jsonDecode(response.body);
          mensagem = data['error'] ?? mensagem;
        } catch (_) {}

        _mostrarMensagem(mensagem, erro: true);
      }
    } catch (e) {
      _mostrarMensagem(
        'Erro de conexão com o servidor.',
        erro: true,
      );
    } finally {
      if (mounted) {
        setState(() {
          _enviando = false;
        });
      }
    }
  }

  // ---------- Interface ----------

  @override
  Widget build(BuildContext context) {
    final materia = widget.turma['materia']?.toString() ?? '';
    final turma = widget.turma['turma']?.toString() ?? '';

    final podeEnviar = !_enviando &&
        !_carregandoDatas &&
        _datasDisponiveis.isNotEmpty;

    return Scaffold(
      appBar: AppBar(
        title: Text(
          widget.parentId == null
              ? 'Enviar Atestado'
              : 'Reenviar Justificativa',
        ),
        backgroundColor: AppColors.surface,
        foregroundColor: AppColors.primary,
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // Orientação do professor
              if (widget.feedback != null) ...[
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: Colors.orange.shade50,
                    border: Border.all(
                      color: Colors.orange.shade300,
                    ),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Orientação do professor',
                        style: TextStyle(
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(widget.feedback!),
                    ],
                  ),
                ),
                const SizedBox(height: 24),
              ],

              Text(
                '$materia — $turma',
                style: const TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.bold,
                ),
              ),

              const SizedBox(height: 24),

              // Motivo
              const Text(
                'Motivo',
                style: TextStyle(fontWeight: FontWeight.w600),
              ),

              const SizedBox(height: 8),

              TextFormField(
                controller: _motivoController,
                maxLines: 5,
                decoration: InputDecoration(
                  hintText: 'Descreva o motivo da falta',
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                ),
                validator: (value) {
                  if (value == null || value.trim().length < 10) {
                    return 'Descreva o motivo com pelo menos 10 caracteres.';
                  }

                  return null;
                },
              ),

              const SizedBox(height: 24),

              // Anexo
              const Text(
                'Atestado (PDF, JPG ou PNG, até 5 MB)',
                style: TextStyle(fontWeight: FontWeight.w600),
              ),

              const SizedBox(height: 8),

              OutlinedButton.icon(
                onPressed: _enviando ? null : _escolherArquivo,
                icon: const Icon(Icons.attach_file),
                label: Text(
                  _arquivo == null
                      ? 'Anexar arquivo'
                      : 'Trocar arquivo',
                ),
              ),

              if (_arquivo != null)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(
                    Icons.description,
                    color: AppColors.primary,
                  ),
                  title: Text(
                    _arquivo!.name,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: IconButton(
                    icon: const Icon(Icons.close),
                    onPressed: _enviando
                        ? null
                        : () {
                            setState(() {
                              _arquivo = null;
                            });
                          },
                  ),
                ),

              const SizedBox(height: 24),

              // Data do ocorrido
              const Text(
                'Data do ocorrido',
                style: TextStyle(fontWeight: FontWeight.w600),
              ),

              const SizedBox(height: 8),

              if (_carregandoDatas)
                const Center(
                  child: CircularProgressIndicator(),
                )
              else if (_erroDatas != null)
                Text(
                  _erroDatas!,
                  style: const TextStyle(color: Colors.red),
                )
              else if (_datasDisponiveis.isEmpty)
                const Text(
                  'Nenhuma aula desta disciplina foi registrada ainda.',
                  style: TextStyle(color: Colors.grey),
                )
              else
                OutlinedButton.icon(
                  onPressed: _enviando ? null : _escolherData,
                  icon: const Icon(Icons.calendar_month),
                  label: Text(
                    _dataSelecionada == null
                        ? 'Selecionar data (dias com aula)'
                        : _formatar(_dataSelecionada!),
                  ),
                ),

              const SizedBox(height: 40),

              // Enviar
              SizedBox(
                width: double.infinity,
                height: 52,
                child: ElevatedButton(
                  onPressed: podeEnviar ? _enviar : null,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.primary,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                  child: _enviando
                      ? const SizedBox(
                          width: 22,
                          height: 22,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : const Text(
                          'Enviar atestado',
                          style: TextStyle(color: Colors.white),
                        ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
