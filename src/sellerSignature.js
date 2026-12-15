// Firma de presentación del vendedor: datos de contacto y una imagen (JPG o PNG) que sale en el PDF
// de sus proformas. Solo JPG y PNG porque son los formatos que admite el generador de PDF.

export const SIGNATURE_MAX_BYTES = 2 * 1024 * 1024;

const text = (value, max) => String(value ?? '').trim().slice(0, max) || null;

// Tipo real de la imagen según sus primeros bytes (no se confía en la extensión).
export function signatureImageType(buffer) {
  if (!buffer || buffer.length < 8) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  return null;
}

// Cargo, teléfono y correo de la firma.
export function parseSellerProfile(body = {}) {
  const profile = {
    title: text(body.title, 80),
    phone: text(body.phone, 40),
    email: text(body.email, 120)
  };
  if (profile.email && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(profile.email)) return { error: 'El correo de la firma no es válido.' };
  if (profile.phone && profile.phone.replace(/\D/g, '').length < 7) return { error: 'El teléfono de la firma no es válido.' };
  return { profile };
}

// Renglones de texto bajo la línea de firma del asesor en el PDF.
export function signatureLines(seller, companyName = '') {
  if (!seller?.name) return { name: companyName || 'Firma autorizada', details: ['Firma autorizada'] };
  const contact = [seller.phone, seller.email].filter(Boolean).join(' · ');
  return {
    name: seller.name,
    details: [[seller.title || 'Asesor comercial', companyName].filter(Boolean).join(' · '), contact].filter(Boolean)
  };
}
