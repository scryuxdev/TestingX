/* cpp-math: modulo WebAssembly numerico para rblx-detective-osint.
   Freestanding (sin libc ni libstdc++): target wasm32-unknown-unknown,
   compila con clang -nostdlib. Funciones EN LOTE sobre buffers f64
   compartidos (g_in / g_out), accesibles por puntero desde JS:

   - risk_batch(n, base): puntajes ponderados de riesgo/anomalia en lote.
       g_in[0..n)     = pesos (uno por senal)
       g_in[n..2n)    = intensidad de cada senal (hits)
       g_out[0..n)    = contribucion de cada senal (w*h, nunca negativa)
       devuelve total = min(base, sum(w*h))

   - normalize_batch(n, lo, hi): curva de normalizacion por lotes.
       g_in[0..n) -> g_out[i] = clamp((v-lo)/(hi-lo), 0, 1)

   - intensity(x, k): escala de intensidad para variables CSS/UI.
       Mezcla lineal <-> smoothstep (hermite) segun k en [0,1].
       JS aplica el resultado a variables CSS (glow del riesgo, etc.).

   - anomaly_z(n, window): anomalias de una serie en lote (picos tras
       inactividad, rotacion de nombres). Media/varianza con ventana
       deslizante; z recortado a >= 0.
       g_in[0..n) = serie  ->  g_out[0..n) = z por punto.
       devuelve max(z).

   - in_f64_ptr() / out_f64_ptr(): punteros i32 a los buffers.

   Compilacion (build.sh):
     clang --target=wasm32-unknown-unknown -O2 -nostdlib -fno-exceptions \
       -fno-rtti -fno-threadsafe-statics \
       -Wl,--no-entry -Wl,--export-all mathcore.cpp -o cpp_math.wasm
*/

static double g_in[8192];
static double g_out[8192];

/* Raiz cuadrada freestanding (Newton-Raphson, sin math.h). */
static double rdo_sqrt(double x) {
    if (x <= 0.0) return 0.0;
    double r = (x >= 1.0) ? x : 1.0;
    for (int i = 0; i < 40; i++) {
        double nr = 0.5 * (r + x / r);
        if (nr == r) break;
        r = nr;
    }
    return r;
}

extern "C" {

__attribute__((export_name("abi_version"))) int abi_version() {
    return 1;
}

__attribute__((export_name("in_f64_ptr"))) int in_f64_ptr() {
    return (int)(long)g_in;
}

__attribute__((export_name("out_f64_ptr"))) int out_f64_ptr() {
    return (int)(long)g_out;
}

/* Puntaje ponderado en lote (riesgo total + contribucion por senal). */
__attribute__((export_name("risk_batch"))) double risk_batch(int n, double base) {
    double total = 0.0;
    for (int i = 0; i < n && i < 8192; i++) {
        double part = g_in[i] * g_in[n + i];
        if (part < 0.0) part = 0.0;
        g_out[i] = part;
        total += part;
    }
    if (total > base) total = base;
    if (total < 0.0) total = 0.0;
    return total;
}

/* Normalizacion por lotes a [0,1] (curvas para umbrales/UI). */
__attribute__((export_name("normalize_batch"))) void normalize_batch(int n, double lo, double hi) {
    double span = hi - lo;
    if (span <= 0.0) span = 1.0;
    for (int i = 0; i < n && i < 8192; i++) {
        double v = (g_in[i] - lo) / span;
        if (v < 0.0) v = 0.0;
        if (v > 1.0) v = 1.0;
        g_out[i] = v;
    }
}

/* Curva de intensidad para variables CSS/UI: mezcla lineal <-> smoothstep. */
__attribute__((export_name("intensity"))) double intensity(double x, double k) {
    if (x < 0.0) x = 0.0;
    if (x > 1.0) x = 1.0;
    if (k < 0.0) k = 0.0;
    if (k > 1.0) k = 1.0;
    double s = x * x * (3.0 - 2.0 * x);
    return x + (s - x) * k;
}

/* Anomalias en lote: |z| por punto con ventana deslizante.
   Historia constante (sd = 0) con desviacion brusca: se aplica un suelo
   relativo de sd para que el pico SI se marque (z se recorta a 99). */
__attribute__((export_name("anomaly_z"))) double anomaly_z(int n, int window) {
    if (window < 3) window = 3;
    if (window > n) window = n;
    double maxz = 0.0;
    for (int i = 0; i < n && i < 8192; i++) {
        int a = i - window;
        if (a < 0) a = 0;
        int m = i - a; /* puntos previos, excluye el actual */
        double mean = 0.0;
        for (int j = a; j < i; j++) mean += g_in[j];
        if (m > 0) mean /= (double)m; else mean = 0.0;
        double var = 0.0;
        for (int j = a; j < i; j++) {
            double d = g_in[j] - mean;
            var += d * d;
        }
        double sd = (m > 1) ? rdo_sqrt(var / (double)m) : 0.0;
        /* Sin historia suficiente (m < 2) no hay z: el punto se queda en 0. */
        double z = 0.0;
        if (m >= 2) {
            double sd_eff = (sd > 1e-9) ? sd : 1e-6 * (1.0 + (mean >= 0.0 ? mean : -mean));
            if (sd_eff < 1e-9) sd_eff = 1e-9;
            z = (g_in[i] - mean) / sd_eff;
            if (z < 0.0) z = 0.0;
            if (z > 99.0) z = 99.0;
        }
        g_out[i] = z;
        if (z > maxz) maxz = z;
    }
    return maxz;
}

} /* extern "C" */
