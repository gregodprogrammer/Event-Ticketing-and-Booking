async function createApiReference() {
  const response = await fetch('/openapi.json');
  const openApiDocument = await response.json();
  document.querySelector('#api-output').textContent = JSON.stringify(openApiDocument, null, 2);
}

createApiReference();
