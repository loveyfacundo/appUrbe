# Demo HTTP: comandos paso a paso

Esta guía permite ejecutar manualmente cada request de la demo desde una terminal. Antes de empezar, el servidor debe estar disponible en `http://localhost:3000` y los usuarios demo deben haberse creado con `npm run setup`. Para enviar las requests desde VS Code, usa la colección [`requests/demo.http`](../requests/demo.http).

Ejecuta los bloques de **preparación** una vez y luego pega cada request **en orden y en la misma terminal**. Los comandos para macOS y Linux requieren Bash (o Zsh en macOS), `curl`, `jq` y Node.js 22.

## Windows: PowerShell

Pega primero este bloque:

```powershell
$baseUrl = 'http://localhost:3000'
$origin = @{ latitude = -27.451; longitude = -58.986; address = 'Plaza 25 de Mayo, Resistencia, Chaco' }
$destination = @{ latitude = -27.438; longitude = -58.968; address = 'Parque 2 de Febrero, Resistencia, Chaco' }
$driverId = '22222222-2222-4222-8222-222222222222'
```

### 1. Iniciar sesión como pasajero

```powershell
$passenger = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/v1/identidad/login" -ContentType 'application/json' -Headers @{ 'X-Correlation-Id' = [guid]::NewGuid().ToString() } -Body (@{ email = 'pasajero.demo@appurbe.test'; password = 'Demo1234' } | ConvertTo-Json)
$passengerToken = $passenger.accessToken
$passenger
```

### 2. Iniciar sesión como chofer

```powershell
$driver = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/v1/identidad/login" -ContentType 'application/json' -Headers @{ 'X-Correlation-Id' = [guid]::NewGuid().ToString() } -Body (@{ email = 'chofer.demo@appurbe.test'; password = 'Demo1234' } | ConvertTo-Json)
$driverToken = $driver.accessToken
$driver
```

### 3. Cotizar el viaje

```powershell
$route = @{ origin = $origin; destination = $destination }
$quote = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/v1/tarifas/estimacion" -ContentType 'application/json' -Headers @{ Authorization = "Bearer $passengerToken"; 'X-Correlation-Id' = [guid]::NewGuid().ToString() } -Body ($route | ConvertTo-Json -Depth 5)
$quote
```

### 4. Asegurar que el chofer esté disponible

```powershell
$availability = @{ available = $true }
Invoke-RestMethod -Method Patch -Uri "$baseUrl/api/v1/conductores/$driverId/disponibilidad" -ContentType 'application/json' -Headers @{ Authorization = "Bearer $driverToken"; 'X-Correlation-Id' = [guid]::NewGuid().ToString() } -Body ($availability | ConvertTo-Json)
```

### 5. Informar la ubicación del chofer

Hazlo justo antes de solicitar el viaje: la ubicación vence a los 15 segundos.

```powershell
$location = @{ latitude = -27.451; longitude = -58.986; accuracyMeters = 10 }
Invoke-RestMethod -Method Post -Uri "$baseUrl/api/v1/flota/$driverId/ubicacion" -ContentType 'application/json' -Headers @{ Authorization = "Bearer $driverToken"; 'X-Correlation-Id' = [guid]::NewGuid().ToString(); 'Idempotency-Key' = [guid]::NewGuid().ToString() } -Body ($location | ConvertTo-Json)
```

### 6. Solicitar el viaje

```powershell
$tripBody = @{ origin = $origin; destination = $destination; scheduledAt = $null }
$trip = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/v1/viajes" -ContentType 'application/json' -Headers @{ Authorization = "Bearer $passengerToken"; 'X-Correlation-Id' = [guid]::NewGuid().ToString(); 'Idempotency-Key' = [guid]::NewGuid().ToString() } -Body ($tripBody | ConvertTo-Json -Depth 5)
$trip
```

### 7. Aceptar el viaje como chofer

```powershell
$acceptance = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/v1/viajes/$($trip.id)/oferta" -ContentType 'application/json' -Headers @{ Authorization = "Bearer $driverToken"; 'X-Correlation-Id' = [guid]::NewGuid().ToString(); 'Idempotency-Key' = [guid]::NewGuid().ToString() } -Body (@{ accept = $true } | ConvertTo-Json)
$acceptance
```

### 8. Consultar el viaje

```powershell
Invoke-RestMethod -Method Get -Uri "$baseUrl/api/v1/viajes/$($trip.id)" -Headers @{ Authorization = "Bearer $passengerToken"; 'X-Correlation-Id' = [guid]::NewGuid().ToString() }
```

### 9. Cancelar el viaje como pasajero o chofer

En estado `ASSIGNED`, tanto el pasajero como el chofer asignado pueden cancelar. Ejecuta solo uno de estos comandos; la cancelación termina el viaje.

```powershell
$cancelBody = @{ reason = 'Prueba de la colección de API' }
Invoke-RestMethod -Method Post -Uri "$baseUrl/api/v1/viajes/$($trip.id)/cancelacion" -ContentType 'application/json' -Headers @{ Authorization = "Bearer $passengerToken"; 'X-Correlation-Id' = [guid]::NewGuid().ToString(); 'Idempotency-Key' = [guid]::NewGuid().ToString() } -Body ($cancelBody | ConvertTo-Json)
```

Para cancelarlo como chofer asignado, usa esta alternativa:

```powershell
Invoke-RestMethod -Method Post -Uri "$baseUrl/api/v1/viajes/$($trip.id)/cancelacion" -ContentType 'application/json' -Headers @{ Authorization = "Bearer $driverToken"; 'X-Correlation-Id' = [guid]::NewGuid().ToString(); 'Idempotency-Key' = [guid]::NewGuid().ToString() } -Body ($cancelBody | ConvertTo-Json)
```

## macOS y Linux: Bash o Zsh

Pega primero este bloque:

```bash
BASE_URL='http://localhost:3000'
DRIVER_ID='22222222-2222-4222-8222-222222222222'
ORIGIN='{"latitude":-27.451,"longitude":-58.986,"address":"Plaza 25 de Mayo, Resistencia, Chaco"}'
DESTINATION='{"latitude":-27.438,"longitude":-58.968,"address":"Parque 2 de Febrero, Resistencia, Chaco"}'
new_uuid() { node -p "require('node:crypto').randomUUID()"; }
```

### 1. Iniciar sesión como pasajero

```bash
PASSENGER_RESPONSE=$(curl -fsS -X POST "$BASE_URL/api/v1/identidad/login" -H 'Content-Type: application/json' -H "X-Correlation-Id: $(new_uuid)" -d '{"email":"pasajero.demo@appurbe.test","password":"Demo1234"}')
PASSENGER_TOKEN=$(printf '%s' "$PASSENGER_RESPONSE" | jq -r '.accessToken')
printf '%s\n' "$PASSENGER_RESPONSE" | jq .
```

### 2. Iniciar sesión como chofer

```bash
DRIVER_RESPONSE=$(curl -fsS -X POST "$BASE_URL/api/v1/identidad/login" -H 'Content-Type: application/json' -H "X-Correlation-Id: $(new_uuid)" -d '{"email":"chofer.demo@appurbe.test","password":"Demo1234"}')
DRIVER_TOKEN=$(printf '%s' "$DRIVER_RESPONSE" | jq -r '.accessToken')
printf '%s\n' "$DRIVER_RESPONSE" | jq .
```

### 3. Cotizar el viaje

```bash
ROUTE=$(jq -nc --argjson origin "$ORIGIN" --argjson destination "$DESTINATION" '{origin:$origin,destination:$destination}')
curl -fsS -X POST "$BASE_URL/api/v1/tarifas/estimacion" -H 'Content-Type: application/json' -H "Authorization: Bearer $PASSENGER_TOKEN" -H "X-Correlation-Id: $(new_uuid)" -d "$ROUTE" | jq .
```

### 4. Asegurar que el chofer esté disponible

```bash
curl -fsS -X PATCH "$BASE_URL/api/v1/conductores/$DRIVER_ID/disponibilidad" -H 'Content-Type: application/json' -H "Authorization: Bearer $DRIVER_TOKEN" -H "X-Correlation-Id: $(new_uuid)" -d '{"available":true}' | jq .
```

### 5. Informar la ubicación del chofer

Hazlo justo antes de solicitar el viaje: la ubicación vence a los 15 segundos.

```bash
curl -fsS -X POST "$BASE_URL/api/v1/flota/$DRIVER_ID/ubicacion" -H 'Content-Type: application/json' -H "Authorization: Bearer $DRIVER_TOKEN" -H "X-Correlation-Id: $(new_uuid)" -H "Idempotency-Key: $(new_uuid)" -d '{"latitude":-27.451,"longitude":-58.986,"accuracyMeters":10}' | jq .
```

### 6. Solicitar el viaje

```bash
TRIP_BODY=$(jq -nc --argjson origin "$ORIGIN" --argjson destination "$DESTINATION" '{origin:$origin,destination:$destination,scheduledAt:null}')
TRIP=$(curl -fsS -X POST "$BASE_URL/api/v1/viajes" -H 'Content-Type: application/json' -H "Authorization: Bearer $PASSENGER_TOKEN" -H "X-Correlation-Id: $(new_uuid)" -H "Idempotency-Key: $(new_uuid)" -d "$TRIP_BODY")
TRIP_ID=$(printf '%s' "$TRIP" | jq -r '.id')
printf '%s\n' "$TRIP" | jq .
```

### 7. Aceptar el viaje como chofer

```bash
ACCEPTANCE=$(curl -fsS -X POST "$BASE_URL/api/v1/viajes/$TRIP_ID/oferta" -H 'Content-Type: application/json' -H "Authorization: Bearer $DRIVER_TOKEN" -H "X-Correlation-Id: $(new_uuid)" -H "Idempotency-Key: $(new_uuid)" -d '{"accept":true}')
printf '%s\n' "$ACCEPTANCE" | jq .
```

### 8. Consultar el viaje

```bash
curl -fsS "$BASE_URL/api/v1/viajes/$TRIP_ID" -H "Authorization: Bearer $PASSENGER_TOKEN" -H "X-Correlation-Id: $(new_uuid)" | jq .
```

### 9. Cancelar el viaje como pasajero o chofer

En estado `ASSIGNED`, tanto el pasajero como el chofer asignado pueden cancelar. Ejecuta solo uno de estos comandos; la cancelación termina el viaje.

```bash
curl -fsS -X POST "$BASE_URL/api/v1/viajes/$TRIP_ID/cancelacion" -H 'Content-Type: application/json' -H "Authorization: Bearer $PASSENGER_TOKEN" -H "X-Correlation-Id: $(new_uuid)" -H "Idempotency-Key: $(new_uuid)" -d '{"reason":"Prueba de la colección de API"}' | jq .
```

Para cancelarlo como chofer asignado, usa esta alternativa:

```bash
curl -fsS -X POST "$BASE_URL/api/v1/viajes/$TRIP_ID/cancelacion" -H 'Content-Type: application/json' -H "Authorization: Bearer $DRIVER_TOKEN" -H "X-Correlation-Id: $(new_uuid)" -H "Idempotency-Key: $(new_uuid)" -d '{"reason":"Prueba de la colección de API"}' | jq .
```

[Volver a «Roles y usuarios de prueba»](../README.md#roles-y-usuarios-de-prueba).
