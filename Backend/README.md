# Backend — Sistema de gestión gastronómica (SaaS multitenant)

Monolito modular en Node.js, TypeScript, Express 5, PostgreSQL y Prisma 7.

La fuente de verdad es `../docs/`: el documento del MVP (producto), el del
Backend (arquitectura y contrato de la API) y el plan de fases. **Si el código y
los documentos no coinciden, manda el documento** — y hay que actualizar el
documento si algo cambió al implementarlo.

Estado actual: **Fase 1 cerrada** — 1.1 (esquema y aislamiento), 1.2
(`create_tenant`), 1.3 (activación, login y sesiones) y 1.4 (ciclo de vida de la
clave, sesiones propias y local suspendido). Su entregable funciona de punta a
punta: se da de alta un local, el Dueño activa su cuenta, entra, consulta `/me`,
cambia su clave, la recupera por código y administra sus sesiones.

**Fase 2 cerrada**, en cuatro partes: 2.1 (el chequeo de permisos y el
catálogo), 2.2 (roles y la escritura de auditoría), 2.3 (usuarios, claves
temporales y quién restablece a quién) y 2.4 (sucursales, ajustes y medios de
pago). Su entregable funciona: el Dueño crea un Encargado y un Recepcionista, y
las pruebas demuestran que cada rol hace solo lo que le corresponde.

Sigue la **Fase 3**: catálogo y precios.

## Arranque

Hace falta Node 22.19 o superior (el documento fija Node 24; ver "Pendientes")
y Docker.

```bash
cp .env.example .env
cp .env.test.example .env.test
npm install
npm run test:local          # levanta Postgres, migra y corre las 525 pruebas
```

`test:local` es el comando que levanta todo: arranca el contenedor, espera su
healthcheck, aplica las migraciones en la base de pruebas y corre Vitest. Sirve
para verificar de cero que el entorno quedo bien.

> **Si tu contenedor es anterior a la base sombra** (se agregó al cerrar la Fase
> 2), el init de Docker no se vuelve a ejecutar sobre un volumen existente. O
> recreás el contenedor con `npm run db:down && npm run db:up`, o creás la base a
> mano:
>
> ```bash
> docker exec gastro-db psql -U postgres -c "CREATE DATABASE gastro_shadow OWNER gastro_migrator;"
> ```
>
> Sin ella, `npm run db:migrate` falla con `P1003`. `db:deploy` y las pruebas no
> la necesitan, y tampoco el CI ni la imagen de Docker: `DATABASE_SHADOW_URL` es
> **opcional**, y si no está, `prisma.config.ts` simplemente no la declara.

Para levantar el servidor:

```bash
npm run db:up               # Postgres 18 en el puerto 5434
npm run db:deploy           # migraciones en la base de desarrollo
npm run dev
curl -i http://localhost:3000/health
```

Los dos `cp` son `copy` en PowerShell. El resto corre igual en cualquier shell:
los scripts de npm no dependen de la sintaxis de variables de entorno, que es
distinta en bash y en PowerShell.

El puerto es 5434 y no el 5432 habitual para no chocar con otros PostgreSQL ya
instalados en la máquina.

## Comandos

| Comando                   | Qué hace                                                          |
| ------------------------- | ----------------------------------------------------------------- |
| `npm run dev`             | Servidor con recarga (`tsx watch`)                                |
| `npm run build`           | Compila a `dist/`                                                 |
| `npm run typecheck`       | `tsc --noEmit`                                                    |
| `npm run lint`            | ESLint, incluidas las reglas de modularidad                       |
| `npm run format`          | Prettier                                                          |
| `npm test`                | Vitest contra PostgreSQL real (la base ya tiene que estar arriba) |
| `npm run test:local`      | Levanta Postgres, migra y corre las pruebas                       |
| `npm run coverage`        | Pruebas con cobertura                                             |
| `npm run db:up`           | Levanta Postgres y espera su healthcheck                          |
| `npm run db:down`         | Baja el contenedor                                                |
| `npm run db:migrate`      | Crea y aplica una migración (desarrollo)                          |
| `npm run db:deploy`       | Aplica las migraciones existentes                                 |
| `npm run db:deploy:test`  | Igual, sobre la base de pruebas                                   |
| `npm run db:reset`        | Borra y recrea la base de desarrollo                              |
| `npm run monitoring:test` | Fuerza un error para verificar el monitoreo                       |
| `npm run create-tenant`   | Da de alta un local (`-- --help` para ver las opciones)           |

## Lo que ya está en pie

**Aislamiento.** `withTenant()` (`src/shared/db/with-tenant.ts`) es el único
camino a la base para las consultas de negocio: abre una transacción y fija
`app.tenant_id` con `set_config(..., true)`. El `true` es lo que hace que el
valor viva solo en esa transacción; sin él quedaría pegado a la conexión del
pool y la request siguiente arrancaría con el tenant de otro local.
`tests/integration/with-tenant.test.ts` cubre exactamente eso, y se verificó
que la prueba **falla** si alguien cambia ese argumento.

Las políticas RLS ya están: 12 tablas con `ENABLE` **y** `FORCE ROW LEVEL
SECURITY`, cada una con su política `tenant_isolation`.
`tests/integration/tenant-isolation.test.ts` siembra dos locales y verifica que
ninguno lea, modifique, borre ni **inserte** filas del otro, que una consulta
sin contexto falle en vez de devolver cero filas, y que el aislamiento aguante
aunque el filtro de la aplicación esté roto.

Hay además pruebas que leen el catálogo de Postgres, y no son redundantes:
`FORCE` solo cambia algo para el dueño de las tablas, y las pruebas corren como
`gastro_app`, que no lo es. Se comprobó que quitando `FORCE` las pruebas de
comportamiento siguen pasando — de ahí que haga falta mirar `pg_class`. Esa
prueba descubre la lista de tablas de la base, así que una tabla nueva con
`tenant_id` a la que se le olvide la política rompe la prueba sola.

El rol de la aplicación no es superusuario, no es dueño de las tablas, no tiene
`BYPASSRLS` y no puede alterar el esquema.

**Tres roles de base.** `gastro_migrator` es dueño de las tablas y ejecuta las
migraciones (`DATABASE_MIGRATION_URL`, que usa solo la CLI de Prisma).
`gastro_app` es el rol de la aplicación (`DATABASE_URL`). Y `gastro_definer`,
con `BYPASSRLS` y sin `LOGIN`, es dueño **solo** de las dos funciones
`SECURITY DEFINER`.

Ese tercer rol no es un lujo: con `FORCE ROW LEVEL SECURITY`, una función que
corra como el rol migrador tampoco puede resolver `slug → tenant_id`, porque el
contexto de tenant es justo lo que se está averiguando. Sigue siendo distinto de
darle `BYPASSRLS` a la aplicación — la superficie privilegiada son dos funciones
chicas. `BYPASSRLS` saltea las políticas pero no los `GRANT`, así que el rol
tiene exactamente dos permisos: `SELECT` en `tenants` e `INSERT` en
`platform_audit_log`.

Los roles se crean en `docker/postgres-init/01-roles.sql` — el mismo archivo que
usa el CI — y los permisos sobre tablas viajan en las migraciones.

**Alta de un local.** `npm run create-tenant` crea en una sola transacción el
local, su configuración, la primera sucursal con su caja, los cuatro medios de
pago, los cuatro roles con sus permisos y el Dueño con un link de activación de
un solo uso. Es idempotente por slug: correrlo dos veces no duplica nada ni
invalida el link ya enviado. Del link solo queda el hash SHA-256 en la base.

Los dos topes en pesos se piden en el alta y, si no se cargan, quedan en 0 — lo
que significa que **todo** egreso requiere aprobación. El script lo avisa fuerte,
porque un Dueño que no lo sepa va a pensar que el sistema está roto.

**Errores.** Todo error sale en `application/problem+json` (RFC 9457) con su
código estable, desde `src/shared/errors/`. El frontend decide por `code`,
nunca por `detail`. Dentro de `v1` los códigos no se renombran. Un error
inesperado es `500 internal_error` sin stack ni SQL: el `requestId` es lo que
lleva al log.

**Arquitectura por módulo.** Cada módulo tiene las mismas capas, y las
dependencias apuntan **siempre hacia adentro**:

```
src/modules/<nombre>/
  api/                     # entrada HTTP
    <nombre>.router.ts     #   solo rutas y middlewares
    <nombre>.controller.ts #   traduce request -> service -> respuesta
    <nombre>.schemas.ts    #   DTOs y validación Zod
  application/
    <nombre>.service.ts    # clase con la lógica de negocio. No conoce req/res
  domain/
    <nombre>.ts            # tipos y reglas PURAS (sin estado, sin clases)
    <nombre>.repository.ts #   los PUERTOS: interfaces, no implementaciones
  infrastructure/
    prisma-<nombre>.repository.ts  # clase que implementa el puerto
  tests/
  <nombre>.module.ts       # instancia e inyecta. Único lugar que hace `new`
  index.ts                 # interfaz pública del módulo
```

`api` → `application` → `domain`, e `infrastructure` → `domain`. El centro no
conoce a nadie.

**Clases con inyección por constructor.** Controllers, services y repositories
son clases. Las dependencias entran por el constructor con `private readonly`, y
son las **interfaces** de `domain/`, no las implementaciones — eso es lo que
permite inyectar un doble y probar un service sin base de datos. Ninguna clase
instancia sus dependencias: eso pasa solo en `<nombre>.module.ts`. No hay
contenedor de inyección: con un monolito modular la composición explícita se lee
mejor.

**Un módulo usa a otro por su service, nunca por su repository.** Se ve en la
firma: `PlatformService` recibe `TenantsService` y `UsersService`.

**Las reglas puras quedan fuera de las clases.** El catálogo de permisos, el
cálculo de permisos efectivos, las reglas del slug, la duración de sesión y los
tokens viven en `domain/` como funciones sin estado. Meterlas en una clase con
constructor no aportaría nada y perderían sus pruebas unitarias sin base de
datos.

**Dos restricciones que el tipo hace cumplir, no un comentario:**

- Un controller **devuelve** `{ status, body, beforeSend, afterCommit }`; no
  escribe en `res`, porque el contexto no lo incluye. Es lo que garantiza que la
  respuesta salga **después** del commit (ver `46efbe6`).
- Un repository recibe la transacción **por método**, no por constructor. Eso es
  lo que mantiene una transacción por request.

**ESLint lo hace cumplir, no la disciplina.** Falla el CI si una capa importa
hacia afuera, si un módulo entra a las capas internas de otro, o si el cliente
Prisma se importa fuera de `shared/db`. Se verificó que detecta las cuatro
violaciones.

**Prisma Client tipado en los repositorios.** El SQL crudo queda reservado para
donde no hay alternativa, y hoy son tres lugares, cada uno documentado: las dos
llamadas a funciones `SECURITY DEFINER` (Prisma no modela llamadas a funciones)
y el `set_config` de `withTenant()`. Importa porque `updated_at` es `NOT NULL`
sin default en la base: con el cliente tipado lo pone `@updatedAt`, y con SQL
crudo había que escribir `now()` a mano en cada insert.

`pretest` corre `prisma generate`, para que el cliente generado no vuelva a
quedar viejo sin que nadie lo note.

**Permisos.** El catálogo vive en el código
(`src/modules/users/permissions.ts`), no en una tabla: es parte del contrato de
la API. El rol Dueño no guarda sus permisos fila por fila — se calculan — así un
permiso nuevo le llega solo sin migrar datos. La plantilla de roles que
`create_tenant` va a copiar está ahí, con una prueba de que no referencia
permisos inexistentes.

**Autenticación.** Contraseñas con **argon2id** (parámetros de OWASP), sesiones
del lado del servidor sin JWT: el token que viaja en la cookie es opaco y de la
base solo sale su SHA-256. La cookie es `__Secure-sid`, con `HttpOnly`,
`Secure`, `SameSite=Strict` y `Path=/l/{slug}` — ese path es lo que evita que el
navegador mande la sesión de un local a las rutas de otro.

Dura 12 horas en los roles de mostrador y 30 días en el repartidor, que lleva el
celular encima. **No hay caché de validación**: revocar tiene que ser inmediato,
porque se usa para dar de baja a un empleado o suspender un local.

Tres detalles que son fáciles de pasar por alto y están cubiertos por pruebas:

- Local inexistente, usuario inexistente, clave incorrecta, cuenta sin activar y
  cuenta dada de baja responden **todos** `401 invalid_credentials`, idéntico. Y
  cuando el usuario no existe **se verifica igual contra un hash señuelo**, para
  que el tiempo de respuesta no delate qué cuentas hay.
- La sesión se busca con RLS ya puesto, así que un token válido de **otro** local
  no aparece y responde 401. No hay forma de averiguar que un token sirve en otro
  lado.
- El token de activación vale **una sola vez**, garantizado por un `UPDATE`
  condicionado a que el token siga puesto, no por un chequeo previo.

**Una transacción por request, y la respuesta después del commit.** El
contexto de ruta (`shared/http/route-context.ts`) es un envoltorio del handler y
no un middleware, porque las transacciones de Prisma viven en un callback. El
handler **devuelve** `{ status, body, beforeSend, afterCommit }` y el envoltorio
escribe la respuesta recién con la transacción confirmada.

No es estilo: la primera versión pasaba `res` al handler y la respuesta salía
antes del commit, así que el cliente recibía un `200` y su cookie de sesión
mientras la transacción todavía podía revertirse. Pasaba siempre en local y
falló en CI. El contexto ya no incluye `res`, así que el error lo rechaza el
compilador — que es una protección más fuerte que una prueba, porque el bug
dependía del tiempo.

**CSRF.** `Sec-Fetch-Site` como señal principal y comparación exacta de `Origin`
como respaldo, en todas las escrituras **incluido el login** (existe el CSRF de
login). Sin ninguna de las dos señales, se rechaza.

**Permisos: un tercer envoltorio, por la misma razón que los otros dos.**
`puede(usuario, permiso, sucursal)` lee `user_branch_roles` y
`role_permissions`, y esas lecturas necesitan la transacción del local: sin
`app.tenant_id` fijado, RLS no devuelve ninguna fila. Un middleware corre
**antes** de `withTenant()`, así que no tiene con qué leer. De ahí
`permissionRoute` (`shared/http/permission-route.ts`), construido sobre
`sessionRoute`:

```
tenantRoute      abre la transacción
sessionRoute     + valida la sesión dentro de la transacción
permissionRoute  + carga los permisos y verifica, dentro de la misma
```

Cada ruta declara **de dónde sale la sucursal**: `tenantWide` para los permisos
de alcance total, o `branchFromQuery` / `branchFromParams`. No hay valor por
defecto, y un `branchId` ausente donde se esperaba no concede nada — falla
cerrado, en vez de adivinar "la primera sucursal del usuario".

El envoltorio es genérico sobre dos tipos y la política se inyecta, porque
`shared/` no depende de ningún módulo. El segundo tipo es el que paga: el módulo
`users` ata el código de permiso al catálogo, así que **una ruta que exija un
permiso inexistente no compila**. Sin eso el error aparecería en producción como
un permiso que nadie tiene.

El router de `users` se arma en `src/app.ts` y no en su propio módulo: necesita
validar la sesión, que es de `auth`, y `auth` ya importa a `users` para calcular
los permisos de `/auth/me`. Cablearlo adentro cerraría un ciclo entre dos
singletons que se evalúan al importar, y eso revienta por TDZ lejos de la causa.

**Rutas de sola sesión.** La tabla de endpoints marca varias lecturas como
"Sesión" y no con un permiso del catálogo: el local, sus sucursales, sus ajustes
y sus medios de pago. Sin eso el frontend no puede ni dibujar la pantalla, y al
cobrar hay que poder elegir un medio de pago.

Para eso está `authenticatedRoute`. La primera versión usaba un permiso que
todos los roles tienen, y eso era mentir: el día que alguien editara ese rol
perdería pantallas que no tienen nada que ver. El envoltorio igual carga los
permisos —el handler los usa para recortar las sucursales al alcance del
usuario— e igual aplica la regla del local suspendido.

**La política de permisos se arma una vez en `src/app.ts` y se reparte.** Tiene
que ser ahí: la arma `users`, pero `users` importa a `auth` (para la sesión) y a
`tenants` (para el slug), y los dos lo importan a él. Ese archivo es el único
que conoce a los tres sin cerrar ningún ciclo, y tener dos armados de la misma
política sería pedir que un día difieran.

`tenants` sí usa el **tipo** de los permisos de `users`, con `import type`: con
`verbatimModuleSyntax` se borra al compilar, así que no queda ningún `require` y
el grafo en ejecución no cambia. Lo que no se puede traer son valores.

**Los horarios de una sucursal son un arreglo de tramos por día**, no un rango
único, porque la rotisería típica cierra a la tarde: el turno partido es el caso
normal. Un `to` menor o igual al `from` cruza la medianoche — sin eso no se
podría expresar el viernes a la noche, que es el horario más rentable. Los
tramos se parten en dos intervalos para detectar solapamientos sin casos
especiales, y los solapamientos se rechazan: un tramo encimado no tiene lectura
obvia y cada pantalla elegiría distinto.

**La auditoría se escribe dentro de la transacción del cambio.** Es lo contrario
de `afterCommit`: ahí van los efectos externos (un email), y lo que se busca es
que salgan recién cuando el cambio ya está firme. Acá se busca lo opuesto — que
el cambio y su rastro se confirmen o se reviertan **juntos**. Un rastro de un
cambio que nunca pasó es peor que no tener rastro, porque el Dueño leería algo
falso en una tabla que a propósito no se puede corregir.

La **redacción de secretos** la hace `AuditService` y no el llamador. Si
dependiera de que cada uno se acuerde, el día que alguno se olvide el hash queda
escrito donde no se puede borrar y encima a la vista de cualquiera con
`audit.view`. El repositorio solo expone `append`: no hay update ni delete,
porque no tener el método es más fuerte que acordarse de no llamarlo.

**Ediciones simultáneas: la `version` va en el `WHERE`.** `UPDATE ... SET ...,
version = version + 1 WHERE id = ? AND version = ?`; si no afecta ninguna fila,
es 409 `version_conflict` con la `currentVersion` para que el cliente recargue
sin adivinar. No se consulta la versión antes de escribir: entre leer y escribir
otra request puede meterse. Olvidarse la `version` es **400 y no 409** — si
pasara sin más, omitirla sería la forma de saltear el control.

El mismo criterio para la unicidad: en vez de preguntar "¿existe este nombre?" y
después insertar, se intenta y se interpreta el error del índice único
(`isUniqueViolation` en `shared/db/errors.ts`, que mira el `code` de Prisma por
estructura para no abrirle la puerta al cliente generado fuera de `shared/db`).
Un chequeo previo deja una ventana donde dos requests pasan las dos.

**Dar acceso a alguien son dos caminos, no uno.** El primer Dueño llega por un
**link** de un solo uso y elige su clave, así que el administrador de plataforma
nunca la conoce. Los empleados llegan por una **clave temporal** que el sistema
genera y muestra una sola vez: doce caracteres de un alfabeto sin `0`/`O` ni
`1`/`I`/`l`, en grupos de cuatro, con 72 horas de vida y
`must_change_password = true`.

La diferencia no es cosmética: un repartidor puede no tener email, y sin clave
temporal no habría forma de darle acceso. Lo incómodo es que quien la genera la
ve, y eso se acepta con una defensa de comportamiento y no de criptografía — si
alguien la usara antes que el empleado, tendría que fijar una clave propia y el
empleado después no podría entrar. Esa diferencia se nota enseguida y queda en
la auditoría.

**Quién restablece la clave de quién.** Restablecer una clave es, en la
práctica, poder entrar como esa persona. La jerarquía es `owner` > `manager` >
`cashier` = `courier`, nadie restablece a un rol igual o superior, y la única
excepción es Dueño sobre Dueño — que es la forma de que un Dueño que perdió el
acceso lo recupere sin llamar a la plataforma.

El caso que el documento no cubría son los roles que **crea el local**: no
tienen clave de plantilla, así que por jerarquía quedarían en el nivel más bajo
y cualquiera con el permiso podría restablecerlos. Como el Dueño puede crear un
rol con `users.manage`, eso sería un camino de escalada. Se cierra con una
segunda condición: a un usuario con `users.manage`, `roles.manage` o
`settings.manage` solo le restablece la clave un Dueño.

**El último Dueño no se puede ir.** Ni por la baja ni quitándole el rol: las dos
cosas dejan al local sin nadie que pueda administrar usuarios, roles ni
configuración, y recuperarlo requeriría entrar a la base a mano. De ahí que el
documento recomiende tener **dos Dueños** por local.

**La clave temporal sin cambiar frena los endpoints de negocio.** 403
`password_change_required`, y las rutas de `auth` quedan exentas por
construcción: usan `sessionRoute` directo y el guard vive en los dos envoltorios
de permisos. Entrar, salir, ver la propia cuenta, cambiar la clave y administrar
las propias sesiones tienen que funcionar — si no, el usuario no podría ni
cumplir con lo que el sistema le pide.

El guard corre **antes** del chequeo de permiso: a quien tiene que cambiar la
clave no le importa qué permiso le falta, le importa que tiene que cambiar la
clave.

**La suspensión del local son dos reglas, en dos lugares.**
`tenantWriteGuard()` frena las escrituras de todos y decide por método HTTP, sin
transacción. `permissionRoute` limita las **lecturas** al Dueño y al Encargado, y
decide por clave de plantilla (`owner`, `manager`) porque la suspensión es una
decisión comercial sobre quién sigue operando: un rol que el Dueño cree con
todos los permisos tampoco entra. El permiso se verifica **primero** y la
suspensión después, así la respuesta solo cambia donde la suspensión cambió algo
— a quien nunca tuvo el permiso se le sigue contestando `permission_denied`, en
vez de hacerle creer que resolviendo la deuda podría entrar.

**Los dos lugares para los efectos que no pueden pasar antes del commit.**
`beforeSend` corre con la transacción confirmada y justo antes de escribir la
respuesta: cookies y cabeceras. `afterCommit` corre con la respuesta ya enviada:
el envío de un email. Un error en `afterCommit` se registra y **no** se propaga,
porque la operación ya está confirmada y propagarlo solo lograría un
`ERR_HTTP_HEADERS_SENT` encima del problema real. No se usa el bus de
`shared/events` para esto: ese bus es explícitamente para lo que _no_ es esencial
a la operación (impresión, avisos), y acá el email es la única forma de completar
el flujo de recuperación.

**Un error que se devuelve en vez de lanzarse.** Lanzar un error aborta la
transacción de la request, y eso es lo correcto casi siempre. La excepción es
cuando lo que falla **tiene que dejar rastro escrito**: el canje del código de
recuperación suma un intento fallido, y si el error se lanzara ese incremento se
iría con el rollback y el límite de cinco intentos no se aplicaría nunca, con lo
que el millón de códigos posibles quedaría alcanzable dentro de los diez minutos
de vida del código. `problemResult(req, error)`
(`shared/http/problem-result.ts`) devuelve el error como resultado, con el mismo
cuerpo `problem+json` que armaría el manejador central — misma forma, mismo
`code`, mismo `requestId`, mismo content-type. Es la excepción, no el camino
normal.

**Ciclo de vida de la clave.** `POST /auth/change-password` pide la clave actual
para cualquier rol, apaga `must_change_password` y `password_expires_at`, y
revoca **las demás** sesiones conservando la actual. El restablecimiento por
email revoca **todas**, que es la diferencia que marca el documento. Una clave
actual incorrecta responde `400 validation_error` en `/currentPassword` y no un
401: el usuario ya tiene sesión válida y un 401 lo mandaría al login en el medio
del cambio.

**Recuperación del Dueño por código.** `POST /auth/password-reset/request`
responde **siempre** 202 con el mismo cuerpo, exista o no la cuenta, y la rama
que no encuentra usuario gasta el mismo tiempo (hash señuelo). Emite seis
dígitos con `randomInt` y guarda el hash con **argon2id**: seis dígitos son un
secreto de baja entropía, que es el caso que argon2 cubre, y la fila se busca
por usuario y no por el hash, así que el hash lento no encarece ninguna
búsqueda. Solo para usuarios activos, con rol de plantilla `owner` y email
verificado.

La entropía no es la defensa — un millón de combinaciones no alcanza. Lo son los
tres límites: diez minutos de vida, cinco intentos por código y tope de pedidos
y de canjes por hora. Y todo fallo del canje devuelve el **mismo** error, sin
distinguir inexistente, vencido, agotado, ya usado ni incorrecto: cada
distinción confirmaría que la cuenta existe.

**Email.** `src/shared/email/` es la única salida, detrás de una interfaz propia.
La implementación cableada hoy **registra el mensaje en el log y no lo envía**:
mandar de verdad necesita dominio verificado, que llega con la Fase 8. El flujo
de recuperación se puede recorrer entero leyendo el log. No hay dependencia de
Resend instalada.

**Sesiones propias.** `GET /auth/sessions` lista las que todavía sirven con
dispositivo, último uso y `current`; nunca el hash del token.
`DELETE /auth/sessions/{id}` cierra una. La sesión de otro usuario, una que no
existe y una propia ya cerrada dan el **mismo** 404 — no es idempotente a
propósito, y así las tres situaciones son indistinguibles. La pertenencia se
verifica en el mismo `UPDATE` que revoca, no con una consulta previa.

**Local suspendido.** `tenantWriteGuard()` responde `403 tenant_suspended` a todo
método que no sea `GET`, `HEAD` u `OPTIONS`. Suspender no corta el acceso, lo
congela: el Dueño y el Encargado siguen entrando a leer reportes y exportar. Hoy
lo monta `POST /auth/activate` y nada más — un local suspendido no incorpora
usuarios nuevos — y el resto de `auth` queda exento a propósito, porque entrar,
salir, cambiar la clave y cerrar sesiones son escrituras técnicas y no de
negocio. El primer módulo con escrituras de negocio (Fase 2) lo monta detrás de
`tenantFromSlug`.

**Monitoreo.** `src/shared/monitoring/` es la única salida hacia Better Stack,
con el SDK compatible con Sentry: cambiar de proveedor es cambiar el DSN. Sin
`MONITORING_DSN` queda inactivo, así que CI y una clonada nueva no necesitan
cuenta. Verificado de punta a punta: el endpoint de ingesta responde 200 y los
errores llegan al panel etiquetados por `tenant_id`. `npm run monitoring:test`
lo reproduce y avisa si falta el DSN.

## Cómo agregar un módulo nuevo

Tomando `catalog` (Fase 3) como ejemplo:

1. **Las tablas primero.** Un archivo `prisma/schema/catalog.prisma` con sus
   modelos, todos con `tenantId`. Después `npm run db:migrate --create-only` y
   completar a mano la migración con `ENABLE` + `FORCE ROW LEVEL SECURITY` y la
   política `tenant_isolation`. La prueba de aislamiento descubre las tablas de
   la base, así que una tabla nueva sin política **rompe la prueba sola**.
2. **`domain/catalog.ts`** — tipos y reglas puras (por ejemplo el redondeo de
   precios). Sin clases ni dependencias.
3. **`domain/catalog.repository.ts`** — la interfaz del puerto, con la
   transacción como primer parámetro de cada método.
4. **`infrastructure/prisma-catalog.repository.ts`** — la clase que lo
   implementa con Prisma Client. Anotá los tipos de los parámetros: `implements`
   no da tipado contextual.
5. **`application/catalog.service.ts`** — la clase con la lógica. Recibe el
   puerto por constructor. Si necesita otro módulo, recibe **su service**.
6. **`api/catalog.schemas.ts`**, **`catalog.controller.ts`** y
   **`catalog.router.ts`** — validación, traducción HTTP y rutas.
7. **`catalog.module.ts`** — hace los `new` y los conecta; exporta `routes`.
8. **`index.ts`** — exporta solo lo que otros módulos pueden usar.
9. **Registrar el router** en `src/app.ts`, en el punto donde ya va `auth`.
10. **Sumar el módulo** a la tabla de dependencias de `docs/Backend…md`.

Las carpetas vacías no se crean por adelantado: `health` no tiene `application/`
ni `domain/` porque no tiene lógica ni datos propios.

## Pendientes conocidos

Ninguno bloquea el desarrollo. El paso a paso está en
[`../docs/pendientes-fase-0.md`](../docs/pendientes-fase-0.md).

- **Bug menor: un `POST` sin cuerpo, con `Content-Type: application/json` y
  **sin** `Content-Length`, responde 415.** `jsonOnly()` contempla el `POST` sin
  cuerpo _y sin_ `Content-Type`, pero cuando la cabecera está y no hay forma de
  saber si hay cuerpo, `req.is('application/json')` devuelve `null` — Express
  responde eso cuando la request no declara `Content-Length` ni
  `Transfer-Encoding` — y el middleware lo trata como tipo no soportado. Un
  `POST` así es válido según RFC 9110.

  **Alcance real, medido:** `curl -X POST -H Content-Type:application/json` sin
  `-d` da 415; el mismo pedido agregando `Content-Length: 0` pasa. Los clientes
  que mandan `Content-Length: 0` **no** están afectados, y `fetch` es uno de
  ellos (verificado: manda `content-length: 0`). Así que el frontend no lo va a
  ver: muerde a clientes escritos a mano y a herramientas tipo `curl`.

  Encontrado al verificar la fase 1.4 a mano. No se corrigió acá para no
  mezclar un arreglo con la fase; es anterior a 1.4 (viene de `jsonOnly`,
  Fase 0). Las pruebas automáticas no lo detectan porque supertest manda
  `Content-Length: 0`.

- **Envío real de email.** `shared/email` registra en el log en vez de enviar.
  Conectar Resend necesita dominio verificado y es Fase 8. Hasta entonces, el
  Dueño no puede recuperar su clave sin que alguien le lea el log: es la
  limitación más visible de lo que hay hoy.
- **Cambio de email, y la verificación que queda vieja.** Son **un solo
  pendiente**, decidido así al cerrar la 2.3. `POST /auth/email-change/request`
  y `/confirm` están en el documento y no implementados: son otro flujo de
  verificación por email completo, y sin envío real no se pueden probar de punta
  a punta. Lo que hoy falta por eso es que **cambiar el email no revisa su
  verificación**: `PATCH /users/{id}` no toca `email_verified_at`. Para un
  usuario creado por el Dueño no cambia nada (nace sin verificar), pero un Dueño
  con email verificado que se cambie la dirección dejaría verificada una casilla
  que nadie confirmó — y con ella podría pedir el código de recuperación. El
  arreglo correcto es el flujo con confirmación, así que **las dos mitades van
  juntas a la Fase 8**, que es donde entra el envío real.
- **Lectura del historial de auditoría.** El escritor ya está (Fase 2.2) y los
  cambios de roles dejan su rastro, pero `GET /audit-log` —la pantalla que el
  Dueño consulta, con paginación por cursor— es Fase 7. Hoy el rastro existe y
  no se puede leer por la API.
- **Los nombres no son únicos en `branches` ni en `payment_methods`.** `roles` y
  `users` sí tienen índice único; estas dos no, así que un local puede tener dos
  sucursales "Centro" o dos medios "Efectivo". Elegir en una lista con dos
  iguales es confuso. No se agregó la restricción porque ni el documento ni el
  esquema la piden, y agregarla es un cambio de contrato: hay una prueba en cada
  módulo que **afirma el comportamiento actual**, así que si se decide agregarla,
  esas pruebas se ponen en rojo y hay que cambiarlas a propósito.
- **Se pueden dar de baja TODOS los medios de pago**, y el local queda sin forma
  de cobrar. Misma situación que arriba: no hay un `last_payment_method` en el
  documento, y hay una prueba que lo deja registrado. La regla análoga sí existe
  para sucursales (`last_branch`) y para el último Dueño (`last_owner`), porque
  ésas se acordaron explícitamente.
- **Los medios de pago no tienen `version`.** Son la única entidad editable de la
  Fase 2 sin control de ediciones simultáneas: la tabla no tiene la columna y la
  tabla de endpoints no la pide. Tienen dos campos y se tocan una vez al dar de
  alta el local, así que la ventana es teórica — pero es una asimetría y conviene
  saberla.
- **`branch_in_use` todavía no verifica nada.** El documento pide 422
  `branch_in_use` al dar de baja una sucursal con caja abierta o pedidos en
  curso, y esas tablas no existen (`cash_sessions` es Fase 6, `orders` es Fase
  5). El endpoint ya existe y el lugar donde entra el chequeo está marcado en
  `canDeactivateBranch`; cuando esas fases lleguen, se suma ahí y el endpoint no
  cambia.
- **Límites en memoria.** Los de login y de recuperación de clave viven en el
  proceso. Alcanza porque el MVP corre **una** instancia; con varias, cada
  límite se multiplica por la cantidad de instancias y hay que moverlos a la
  base o a un almacén compartido.
- **Node 24.** El documento fija Node 24 (LTS activa); la máquina de desarrollo
  tiene 22.19. Prisma 7 pide 20.19 como mínimo y Express 5 pide 18, así que
  todo funciona, y el `Dockerfile` y el CI ya usan Node 24. Es una diferencia
  entre el entorno local y producción: conviene cerrarla con fnm y un
  `.node-version` antes del piloto.
- **`release` en el monitoreo.** Sin ese campo no se pueden agrupar los errores
  por versión desplegada ("este bug apareció en el deploy de ayer"). Es pasarle
  el SHA del commit o la versión del `package.json` a `Sentry.init`. Conviene
  antes del piloto.
- **Integraciones del SDK de monitoreo.** `@sentry/node` v11 instala por defecto
  decenas de integraciones que este proyecto no usa (Google GenAI, Mistral,
  Firebase, ClickHouse). No rompe nada, pero infla el arranque: se recorta
  declarando `integrations` explícitas.
- **dependency-cruiser** para detectar ciclos entre módulos: con los módulos de
  la Fase 0 todavía no aporta. Los límites ya los hace cumplir ESLint.
- **Monitores de Better Stack** (uptime de `/health`, heartbeats de tareas
  programadas, webhook de WhatsApp): necesitan una URL pública, así que son
  Fase 8. El plan gratuito da 10 monitores y 100.000 excepciones por mes, que
  alcanza con margen.
- **Uso comercial del plan gratuito de Better Stack**: su página lo describe
  como para "proyectos personales" y no lo prohíbe explícitamente. Falta
  confirmarlo con su soporte antes de cobrarle a un local.

### Resueltos

- **`must_change_password` ahora se hace cumplir del lado del servidor.** Todo
  endpoint de negocio responde 403 `password_change_required` mientras la bandera
  siga en true; las rutas de autenticación quedan exentas **por construcción**,
  porque usan `sessionRoute` directo y el guard vive en los dos envoltorios de
  permisos.

  Se resolvió antes de la Fase 3 por el costo de postergarlo: con doce endpoints
  la decisión de qué queda permitido es acotada, y con los ochenta de la Fase 7
  habría que auditarlos todos. El agujero era real — la clave temporal la ve
  quien da el alta, y la defensa que describe el documento (el empleado nota que
  alguien la usó) sólo funciona si el intruso la **cambia**.

  La bandera viaja en `SessionInfo`, que la validación de sesión ya trae con la
  fila del usuario: no agrega una consulta por request.

- **`prisma migrate dev`**, que no funcionaba y obligaba a escribir cada
  migración a mano. Se resolvió antes de la Fase 3, que es la tanda de
  migraciones más grande del proyecto. Hicieron falta tres cosas, y las dos
  últimas no eran obvias:

  1. Una base sombra declarada (`DATABASE_SHADOW_URL` + `shadowDatabaseUrl` en
     `prisma.config.ts`) y creada por el init de Docker. Prisma **no** la crea si
     se la declara explícita: falla con `P1003`.
  2. El `GRANT USAGE, CREATE ON SCHEMA public TO gastro_definer` **dentro** de la
     migración de la fase 1.2. Estaba sólo en el SQL de inicialización, base por
     base, y Prisma le hace `DROP SCHEMA public CASCADE` a la sombra antes de
     reaplicar — lo que borra cualquier permiso previo. De paso arregla un riesgo
     real de despliegue: esa migración no podía aplicarse sola sobre una base
     limpia, que es justo lo que va a pasar en producción (Fase 8).
  3. Declarar `user_branch_roles_unique` en el esquema Prisma. Sin eso, `migrate
dev` veía un índice que no conoce y generaba `DROP INDEX` en **cada** diff:
     la próxima migración habría borrado en silencio la protección contra
     asignaciones globales duplicadas.

  Cambiar una migración ya aplicada altera su checksum, así que se actualizó a
  mano en `gastro` y `gastro_test` para no perder los locales de prueba. Un
  entorno nuevo no necesita nada.

- **Reactivar a un usuario dado de baja.** `POST /users/{id}/reactivate`, en la
  fase 2.4. Se consideró postergarlo a la Fase 8 junto con el pendiente del
  email y se descartó: el objetivo de esa fase es "operar el sistema sin tocar
  la base a mano", pero ninguna de sus **tareas** lo cubría —su panel es el del
  administrador de plataforma, y su "gestión de locales" es estado, plan y
  sucursales, no los usuarios de un local—. Mandarlo ahí no era postergarlo sino
  dejarlo sin dueño, y entre medio hay cinco fases donde una baja equivocada no
  tendría arreglo, incluido el onboarding del piloto.

- El aviso de `npm audit` por un ReDoS en `effect`: `@prisma/config` lo fija en
  `3.20.0` y la vulnerabilidad afecta a `<=3.22.0`, así que hay un `overrides`
  a `3.22.5` en `package.json` — mismo major, y se verificó que la CLI de Prisma
  y las migraciones siguen funcionando. **No borrar ese override sin revisar
  `npm audit` antes.** Cuando Prisma suba `effect` por su cuenta
  (`npm view @prisma/config dependencies.effect`), se puede quitar.
