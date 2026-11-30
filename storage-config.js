// Atenis — configuración de almacenamiento de medios.
//
// Fase AWS activa desde 2026-11-30: los vídeos e imágenes subidos desde
// Admin van a Amazon S3 (bucket atenis-media-mediabucket-3p3hnjax24f5) y se
// sirven por CloudFront. Para volver atrás, cambia provider a 'cloudinary'.
window.ATENIS_STORAGE_CONFIG = {
  provider: 'aws',
  aws: {
    presignEndpoint: 'https://3diebn5l3yne2xw4gbeolgcw5q0fskfi.lambda-url.us-east-1.on.aws/',
    publicBaseUrl: 'https://dqujv3ozc36gj.cloudfront.net',
    region: 'us-east-1',
    // Sin respaldo silencioso: la subida va a AWS o falla a la vista.
    fallbackToCloudinary: false
  },
  cloudinary: {
    cloudName: 'dubsgko2k',
    uploadPreset: 'atenis_mini',
    folder: 'atenis-series'
  }
};
