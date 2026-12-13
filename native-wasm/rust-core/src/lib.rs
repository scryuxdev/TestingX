/* rust-core: modulo WebAssembly para rblx-detective-osint.
   Funciones PURAS de alto computo (sin alloc, sin std, sin deps):

   - cross_ids(n1, n2): cruce masivo de IDs numericos inmutables
     (groupId / ownerId del objetivo contra las listas marcadas).
     Entrada: IN[0..n1) = ids del usuario (ordenados asc),
              IN[n1..n1+n2) = ids marcados (ordenados asc).
     Salida:  OUT[0..m) = interseccion (sin duplicados).
     Devuelve: m (numero de coincidencias).

   - graph_chain(edges, start): componente conexa del grafo de alts (BFS).
     Entrada: IN[0..2*edges) = pares [from, to] de cada arista.
              start = userId de origen.
     Salida:  OUT[0..m) = miembros de la cadena EXCLUYENDO el origen.
     Devuelve: m.

   - hist_aggregate(recs): agregacion de lotes del historial 45 dias.
     Entrada: IN[0..3*recs) = triples [placeId, diasAtras, 0].
     Salida:  OUT[0..3*t) = triples [placeId, vecesVisto, ultimoDiaAtras].
     Devuelve: t (numero de placeIds unicos).

   - hist_filter(recs, cutoff): filtrado TTL de lotes 45 dias.
     Entrada: triples [placeId, diasAtras, 0]; cutoff = dias maximos.
     Salida:  triples conservados (diasAtras <= cutoff).
     Devuelve: numero de triples conservados.

   - in_ptr() / out_ptr(): punteros (i32) a los buffers compartidos f64.
     JS escribe/lee con DataView sobre la memoria exportada ("memory").
     Los IDs de Roblox caben exactos en f64 hasta 2^53.

   Compilacion:
     rustc --crate-type cdylib --target wasm32-unknown-unknown \
           -C opt-level=z -C panic=abort -o rust_core.wasm src/lib.rs
   (o `bash build.sh`, que usa cargo si esta disponible). */

#![no_std]
#![allow(static_mut_refs)]

use core::panic::PanicInfo;

#[panic_handler]
fn rdo_panic(_info: &PanicInfo) -> ! {
    loop {}
}

const CAP: usize = 16384;
const QUEUE_CAP: usize = 4096;

static mut IN_BUF: [f64; CAP] = [0.0; CAP];
static mut OUT_BUF: [f64; CAP] = [0.0; CAP];
static mut QUEUE: [f64; QUEUE_CAP] = [0.0; QUEUE_CAP];

/* --- Punteros a los buffers compartidos --- */

#[no_mangle]
pub extern "C" fn in_ptr() -> *mut f64 {
    unsafe { IN_BUF.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn out_ptr() -> *mut f64 {
    unsafe { OUT_BUF.as_mut_ptr() }
}

/* --- Marcador de ABI para que el puente JS valide el modulo --- */

#[no_mangle]
pub extern "C" fn abi_version() -> i32 {
    1
}

/* --- Auxiliar: busqueda lineal en OUT[0..m) (grafos pequenos) --- */
unsafe fn out_seen(v: f64, m: usize) -> bool {
    let mut i = 0;
    while i < m {
        if OUT_BUF[i] == v {
            return true;
        }
        i += 1;
    }
    false
}

/* --- Cruce masivo de IDs: interseccion de dos lotes ordenados --- */
#[no_mangle]
pub extern "C" fn cross_ids(n1: i32, n2: i32) -> i32 {
    unsafe {
        let n1 = (n1.max(0) as usize).min(CAP);
        let n2 = (n2.max(0) as usize).min(CAP - n1);
        let mut i = 0;
        let mut j = 0;
        let mut m = 0;
        while i < n1 && j < n2 {
            let a = IN_BUF[i];
            let b = IN_BUF[n1 + j];
            if a == b {
                if m == 0 || OUT_BUF[m - 1] != a {
                    OUT_BUF[m] = a;
                    m += 1;
                }
                i += 1;
                j += 1;
            } else if a < b {
                i += 1;
            } else {
                j += 1;
            }
        }
        m as i32
    }
}

/* --- Componente conexa del grafo de alts (BFS con cola estatica) --- */
#[no_mangle]
pub extern "C" fn graph_chain(edges: i32, start: f64) -> i32 {
    unsafe {
        let e = (edges.max(0) as usize).min(CAP / 2);
        let mut m: usize = 0; // miembros escritos en OUT (sin el origen)
        let mut qlen: usize = 0;
        let mut qhead: usize = 0;
        QUEUE[qlen] = start;
        qlen += 1;

        while qhead < qlen && qlen < QUEUE_CAP {
            let cur = QUEUE[qhead];
            qhead += 1;
            let mut k = 0;
            while k < e {
                let from = IN_BUF[2 * k];
                let to = IN_BUF[2 * k + 1];
                if from == cur || to == cur {
                    let other = if from == cur { to } else { from };
                    if other != start && !out_seen(other, m) && m < CAP {
                        OUT_BUF[m] = other;
                        m += 1;
                        QUEUE[qlen] = other;
                        qlen += 1;
                    }
                }
                k += 1;
            }
        }
        m as i32
    }
}

/* --- Agregacion del historial 45d: agrupa por placeId --- */
#[no_mangle]
pub extern "C" fn hist_aggregate(recs: i32) -> i32 {
    unsafe {
        let r = (recs.max(0) as usize).min(CAP / 3);
        let mut t: usize = 0; // triples en OUT
        for i in 0..r {
            let pid = IN_BUF[3 * i];
            let day = IN_BUF[3 * i + 1];
            let mut found = false;
            let mut j = 0;
            while j < t {
                if OUT_BUF[3 * j] == pid {
                    OUT_BUF[3 * j + 1] += 1.0; // veces visto
                    if day < OUT_BUF[3 * j + 2] {
                        OUT_BUF[3 * j + 2] = day; // ultimo dia (minimo)
                    }
                    found = true;
                    break;
                }
                j += 1;
            }
            if !found && t < CAP / 3 {
                OUT_BUF[3 * t] = pid;
                OUT_BUF[3 * t + 1] = 1.0;
                OUT_BUF[3 * t + 2] = day;
                t += 1;
            }
        }
        t as i32
    }
}

/* --- Filtrado TTL 45d: conserva triples con diasAtras <= cutoff --- */
#[no_mangle]
pub extern "C" fn hist_filter(recs: i32, cutoff: i32) -> i32 {
    unsafe {
        let r = (recs.max(0) as usize).min(CAP / 3);
        let cut = f64::from(cutoff);
        let mut m = 0;
        for i in 0..r {
            let day = IN_BUF[3 * i + 1];
            if day <= cut && m < CAP / 3 {
                OUT_BUF[3 * m] = IN_BUF[3 * i];
                OUT_BUF[3 * m + 1] = day;
                OUT_BUF[3 * m + 2] = IN_BUF[3 * i + 2];
                m += 1;
            }
        }
        m as i32
    }
}
