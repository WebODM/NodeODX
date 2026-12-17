/*
NodeODX App and REST API to access ODX.
Copyright (C) 2026 NodeODX Contributors

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/
"use strict";
const os = require('os');
const fs = require('fs');
const execFile = require('child_process').execFile;

// @param meminfo {String} content of /proc/meminfo
// @return {Number} bytes, or NaN if it cannot be computed
function parseLinuxMeminfo(meminfo){
    const get = key => {
        const m = new RegExp("^" + key + ":\\s+(\\d+)\\s+kB", "m").exec(meminfo);
        return m ? parseInt(m[1], 10) * 1024 : NaN;
    };

    const available = get("MemAvailable");
    if (!isNaN(available)) return available;

    // Kernels older than 3.14
    return get("MemFree") + get("Buffers") + get("Cached");
}

// @param vmStat {String} output of the vm_stat program
// @return {Number} bytes, or NaN if it cannot be computed
function parseDarwinVmStat(vmStat){
    const pageSize = /page size of (\d+) bytes/.exec(vmStat);
    const get = key => {
        const m = new RegExp("^" + key + ":\\s+(\\d+)", "m").exec(vmStat);
        return m ? parseInt(m[1], 10) : NaN;
    };

    return (get("Pages free") + get("Pages inactive") + get("Pages speculative")) *
            (pageSize ? parseInt(pageSize[1], 10) : NaN);
}

module.exports = {
    parseLinuxMeminfo,
    parseDarwinVmStat,

    // Get the memory of the system, in bytes
    // @param cb {Function} cb({total, available}), never fails
    mem: function(cb){
        const total = os.totalmem();
        const done = available => {
            if (isNaN(available) || available < 0 || available > total) available = os.freemem();
            cb({ total, available });
        };
        const platform = os.platform();

        if (platform === "linux"){
            fs.readFile("/proc/meminfo", "utf8", (err, meminfo) => {
                done(err ? NaN : parseLinuxMeminfo(meminfo));
            });
        }else if (platform === "darwin"){
            execFile("/usr/bin/vm_stat", (err, stdout) => {
                done(err ? NaN : parseDarwinVmStat(stdout.toString()));
            });
        }else{
            // On Windows this already is the available memory
            done(NaN);
        }
    }
};
