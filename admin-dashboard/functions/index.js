export function onRequestGet(context) {
  const url = new URL(context.request.url);
  if (
    (url.hostname === 'bansosnetflix.my.id' || url.hostname === 'www.bansosnetflix.my.id') &&
    url.pathname === '/'
  ) {
    return Response.redirect('https://bansosnetflix.my.id/hp', 302);
  }
  return context.next();
}
