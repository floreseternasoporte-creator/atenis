// Atenis — configuración de almacenamiento de medios.
//
// Fase AWS (preparada, sin activar): los vídeos e imágenes subidos desde
// Admin pueden ir a Amazon S3 y servirse por CloudFront. Para activarlo:
//   1. Despliega la plantilla de aws/template.yaml (ver AWS_PREP.md).
//   2. Pega aquí la Function URL de presign y el dominio de CloudFront.
//   3. Cambia provider a 'aws' y sube storage-config.js?v=2 en app.html.
//
// Mientras provider siga en 'cloudinary', la app se comporta igual que hoy.
window.ATENIS_STORAGE_CONFIG = {
  provider: 'cloudinary',
  aws: {
    // Ejemplo: 'https://abc123.lambda-url.us-east-1.on.aws/'
    presignEndpoint: '',
    // Ejemplo: 'https://d123abc.cloudfront.net'
    publicBaseUrl: '',
    region: 'us-east-1',
    // Si S3 falla durante la transición, reintenta con Cloudinary.
    fallbackToCloudinary: true
  },
  cloudinary: {
    cloudName: 'dubsgko2k',
    uploadPreset: 'atenis_mini',
    folder: 'atenis-series'
  }
};
