# Arista Academy Booking

MVP completo para reservas de clases de academia con control de cupos, lista de espera, asistencia y panel operativo por roles.

## Stack
- Backend: Node.js, Express, PostgreSQL
- Auth: JWT + bcrypt
- Frontend: HTML/CSS/JavaScript (SPA sin framework)
- Infra: Docker Compose

## Features implementadas
- Autenticación:
  - `register` (estudiantes)
  - `login`
  - sesión persistente
- Roles:
  - `admin`
  - `coach`
  - `student`
- Clases:
  - crear, editar y eliminar clases (según rol)
  - filtro por fecha
- Reservas:
  - reservar clase
  - cancelación
  - lista de espera automática cuando se llena el cupo
  - promoción automática desde waitlist cuando alguien cancela
- Operación:
  - roster por clase
  - marcar asistencia (`attended`) o `no_show`
- Dashboard:
  - clases totales
  - reservas activas
  - waitlist
  - asistencia/no-show
  - ocupación
- Gestión de usuarios (admin):
  - crear users con rol
  - listado de usuarios

## Credenciales iniciales
El sistema crea automáticamente este usuario al iniciar si no existe:
- usuario: `admin`
- contraseña: `admin123`

## Levantar local
```bash
docker compose up -d --build
```

## URLs
- Frontend: `http://localhost:8081`
- API root: `http://localhost:3001/`
- API health: `http://localhost:3001/health`

## Endpoints principales
### Auth
- `POST /auth/register`
- `POST /auth/login`
- `GET /auth/me`

### Usuarios (admin)
- `GET /users`
- `POST /users`

### Clases
- `GET /classes?date=YYYY-MM-DD`
- `POST /classes` (`admin`, `coach`)
- `PATCH /classes/:id` (`admin`, `coach`)
- `DELETE /classes/:id` (`admin`)

### Reservas
- `POST /classes/:id/book`
- `DELETE /classes/:id/book`
- `GET /my-bookings`

### Operación
- `GET /classes/:id/bookings` (`admin`, `coach`)
- `PATCH /classes/:id/attendance` (`admin`, `coach`)

### Dashboard
- `GET /dashboard/summary?from=YYYY-MM-DD&to=YYYY-MM-DD`

## Próximos pasos recomendados
- Validaciones de colisiones de horario (coach/room)
- Notificaciones (email/WhatsApp)
- Calendario UI semanal/mensual
- Tests API (Jest/Supertest)
- Deploy (Render + Neon/Supabase Postgres)
