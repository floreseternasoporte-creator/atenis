# Atenis — Fase 2: todo a AWS

Meta: salir de Firebase por completo. Fase 1 (media) ya vive en S3 + CloudFront.
Fase 2 mueve **acceso y datos** a AWS:

- **Cognito** (`atenis-users`): cuentas con correo y contraseña. Sustituye Firebase Auth.
- **DynamoDB**: tabla de catálogo y tabla de datos por usuario (Mi Lista, perfiles, ajustes, suscripción, historial, avisos). Sustituye la RTDB.
- **HTTP API + Lambda** (`aws/phase2/api`): `GET /catalog` público; escribir catálogo solo admin; `/me/{kind}` con sesión Cognito.
- Plantilla: `aws/phase2/template.yaml` (stack nuevo, p. ej. `atenis-data`).

## Despliegue

1. Subir `atenis-api-v1.zip` (contenido de `aws/phase2/api/`) al bucket `atenis-deploy-artifacts-20261130`.
2. Crear el stack con `aws/phase2/template.yaml`.
3. Guardar los outputs (ApiUrl, UserPoolId, UserPoolClientId, tablas).
4. Migrar el catálogo: `CATALOG_TABLE=<tabla> python3 tools/migrate_firebase_to_dynamo.py --apply`.
5. Cambiar el cliente a Cognito + API y verificar login, catálogo, Admin y Mi Lista.

## Lo que hay que saber

- Las contraseñas de Firebase **no se pueden importar** a Cognito: cada cuenta entra con «restablecer contraseña» la primera vez.
- El catálogo se migra tal cual; los vídeos ya están en S3/CloudFront (fase 1).
- Hasta el corte, Firebase sigue siendo la fuente viva: no borrar nada de Firebase antes de verificar el corte.
