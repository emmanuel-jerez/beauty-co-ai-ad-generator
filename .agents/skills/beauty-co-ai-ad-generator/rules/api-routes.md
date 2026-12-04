# API Routes

Also load `rules/route-modules.md` when editing any React Router route module,
including API-style routes under `app/routes/`.

## Response Shape

API routes return a consistent shape:

```ts
{
  success: boolean;
  data?: T;
  error?: string;
}
```

## Error Handling

- Wrap handler bodies in appropriate error handling.
- Use `catch (error: unknown)`.
- Narrow errors before reading `.message`.
- Return sanitized error messages to clients.

## Validation

- Validate request bodies, form data, and webhook payloads with the shared Zod
  schemas under `app/schemas/`.
- Do not use assertions such as `formData.get("message") as string`.

## Structure

Route-specific API types live beside the handler in a `*.types.ts` file.
