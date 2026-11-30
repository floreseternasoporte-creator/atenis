# Atenis en AWS — fase 1: vídeos en S3

Estado: **preparado, no activado**. La app sigue subiendo a Cloudinary hasta
que se despliegue AWS y se cambie `storage-config.js`.

## Qué cambia y qué no

- **Vídeos e imágenes de Admin:** Amazon S3 (bucket privado) servidos por
  CloudFront. La URL guardada en Firebase pasa a ser la de CloudFront.
- **Cuentas, catálogo, progreso y Mi Lista:** siguen en Firebase
  (`clack-koder`) en esta fase. Mover Auth/datos a Cognito/DynamoDB es una
  fase 2 separada, porque toca sesiones y reglas de seguridad.
- **Reproductor:** no cambia; reproduce cualquier URL HTTPS, incluidas las
  de CloudFront y las viejas de Cloudinary.

## Piezas preparadas

- `storage-config.js`: interruptor de proveedor. Hoy `provider: 'cloudinary'`.
- `app.html`: `uploadMediaFile()` sube a S3 con URL prefirmada cuando AWS
  está configurado; si S3 falla y `fallbackToCloudinary` sigue activo,
  reintenta con Cloudinary durante la transición.
- `aws/template.yaml`: bucket S3 privado con versionado, CloudFront con
  Origin Access Control y Lambda de presign.
- `aws/presign/index.mjs`: solo entrega URLs de subida si el token de
  Firebase es válido y el correo es el administrador de series.
- `tools/migrate_videos_to_s3.py`: migra los medios ya publicados. Por
  defecto es dry-run: no sube ni modifica nada.

## Activación

1. Despliega la plantilla en la cuenta AWS de Atenis:

   ```bash
   cd aws
   sam build
   sam deploy --guided --stack-name atenis-media --region us-east-1
   ```

2. Copia las salidas `PresignEndpoint` y `PublicBaseUrl` en
   `storage-config.js`, cambia `provider` a `'aws'` y sube la versión del
   script en `app.html` (`storage-config.js?v=2`).

3. Publica y prueba una subida corta desde Configuración → Admin. El
   episodio debe guardar una URL `https://…cloudfront.net/videos/…` y
   reproducirse en el teléfono.

4. Migra el catálogo existente:

   ```bash
   python3 tools/migrate_videos_to_s3.py \
     --bucket NOMBRE_BUCKET --public-base-url https://d123.cloudfront.net
   ```

   Revisa `aws-migration-map.json`. Después, con credenciales AWS y un
   token de Firebase con permiso de escritura:

   ```bash
   FIREBASE_ID_TOKEN=... python3 tools/migrate_videos_to_s3.py \
     --bucket NOMBRE_BUCKET --public-base-url https://d123.cloudfront.net \
     --upload --apply-firebase
   ```

5. Cuando todo reproduzca desde CloudFront, pon
   `fallbackToCloudinary: false` y deja de subir a Cloudinary.

## Seguridad y límites

- El bucket es privado: nadie lee S3 directo; CloudFront firma el origen.
- La Lambda verifica firma, proyecto, expiración y correo administrador del
  token de Firebase antes de prefirmar. Las URLs de subida duran 15 minutos.
- Una subida simple admite hasta 5 GB. Vídeos mayores necesitan subida
  multiparte (fase posterior).
- Los costes dependen del almacenamiento y del tráfico de CloudFront;
  revisa la calculadora de AWS antes de migrar el catálogo completo.

## Vuelta atrás

Pon `provider: 'cloudinary'` en `storage-config.js` y publica. Las URLs de
CloudFront ya guardadas seguirán reproduciéndose; las nuevas volverán a
Cloudinary.
