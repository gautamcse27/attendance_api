const express = require('express');
const cors = require('cors');
const db = require('./db');

const app = express();
app.use(cors());
app.use(express.json());

// Get all attendance records
app.get('/attendance', (req, res) => {
    db.query('SELECT * FROM attendance', (error, results) => {
        if (error) return res.status(500).json({ error });
        res.json(results);
    });
});

// Get attendance records by pinNo (array)
app.get('/attendance/:pinNo', (req, res) => {
    const pinNo = req.params.pinNo;
    db.query('SELECT * FROM attendance WHERE pinNo = ?', [pinNo], (error, results) => {
        if (error) return res.status(500).json({ error });
        if (results.length === 0) return res.status(404).json({ message: 'Attendance records not found' });
        res.json(results);
    });
});

// Get geofence info by pinNo
app.get('/user-geofence/:pinNo', (req, res) => {
    const pinNo = req.params.pinNo;
    db.query('SELECT * FROM user_geofence WHERE pinNo = ?', [pinNo], (error, results) => {
        if (error) return res.status(500).json({ error });
        if (results.length === 0) return res.status(404).json({ message: 'Geofence not found for user' });
        res.json(results[0]);
    });
});

// Get all user geofences
app.get('/user-geofence', (req, res) => {
    db.query('SELECT * FROM user_geofence', (error, results) => {
      if (error) return res.status(500).json({ error });
      res.json(results);
    });
});

// New: Get all users with latest attendance (or null if none)
app.get('/users-with-attendance', (req, res) => {
    const sql = `
      SELECT ug.pinNo, ug.latitude, ug.longitude, ug.allowedRadiusMeters,
             a.name, a.mobileNo, a.latitude AS attLatitude, a.longitude AS attLongitude,
             a.timestamp, a.attendanceMarked
      FROM user_geofence ug
      LEFT JOIN (
          SELECT pinNo, name, mobileNo, latitude, longitude, timestamp, attendanceMarked
          FROM attendance a1
          WHERE timestamp = (
              SELECT MAX(timestamp) FROM attendance a2 WHERE a2.pinNo = a1.pinNo
          )
      ) a ON ug.pinNo = a.pinNo
      ORDER BY ug.pinNo
    `;
    db.query(sql, (error, results) => {
      if (error) return res.status(500).json({ error });
      res.json(results);
    });
});

// Add or update geofence info
app.post('/user-geofence', (req, res) => {
    const data = req.body;
    const sql = `
       INSERT INTO user_geofence (pinNo, latitude, longitude, allowedRadiusMeters)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE latitude = ?, longitude = ?, allowedRadiusMeters = ?
    `;
    const values = [
        data.pinNo, data.latitude, data.longitude, data.allowedRadiusMeters,
        data.latitude, data.longitude, data.allowedRadiusMeters
    ];
    db.query(sql, values, (error) => {
        if (error) return res.status(500).json({ error });
        res.status(200).json({ message: 'Geofence info saved' });
    });
});

// Bulk upload geofence data
app.post('/user-geofence/bulk', (req, res) => {
    const entries = req.body.data;
    if (!Array.isArray(entries) || entries.length === 0) {
        return res.status(400).json({ message: 'Invalid or empty data array' });
    }

    const placeholders = entries.map(() => '(?, ?, ?, ?)').join(',');
    const sql = `
      INSERT INTO user_geofence (pinNo, latitude, longitude, allowedRadiusMeters) 
      VALUES ${placeholders}
      ON DUPLICATE KEY UPDATE latitude=VALUES(latitude), longitude=VALUES(longitude), allowedRadiusMeters=VALUES(allowedRadiusMeters)
    `;

    const params = [];
    entries.forEach(entry => {
        params.push(entry.pinNo, entry.latitude, entry.longitude, entry.allowedRadiusMeters);
    });

    db.query(sql, params, (error, results) => {
        if (error) return res.status(500).json({ message: 'Database error', error });
        res.json({ message: 'Bulk data inserted/updated', affectedRows: results.affectedRows });
    });
});

// Helper for distance (meters)
function calculateDistance(lat1, lon1, lat2, lon2) {
    function toRad(x) {
        return x * Math.PI / 180;
    }
    const R = 6371e3; 
    const φ1 = toRad(lat1);
    const φ2 = toRad(lat2);
    const Δφ = toRad(lat2 - lat1);
    const Δλ = toRad(lon2 - lon1);

    const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
              Math.cos(φ1) * Math.cos(φ2) *
              Math.sin(Δλ/2) * Math.sin(Δλ/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    return R * c;
}

// Add new attendance record with geofence validation
app.post('/attendance', (req, res) => {
    const data = req.body;
    if (!data.pinNo || data.latitude == null || data.longitude == null) {
      return res.status(400).json({ message: 'Missing pinNo or location data' });
    }

    db.query('SELECT * FROM user_geofence WHERE pinNo = ?', [data.pinNo], (err, geofenceResults) => {
        if (err) return res.status(500).json({ error: err });
        if (geofenceResults.length === 0) {
            return res.status(400).json({ message: 'User geofence not configured' });
        }
        const geo = geofenceResults[0];
        const distance = calculateDistance(data.latitude, data.longitude, geo.latitude, geo.longitude);
        if (distance > geo.allowedRadiusMeters) {
            return res.status(400).json({ message: 'Attendance location out of allowed radius' });
        }

        const sql = `INSERT INTO attendance 
            (pinNo, name, mobileNo, latitude, longitude, timestamp, attendanceMarked) 
            VALUES (?, ?, ?, ?, ?, ?, ?)`;
        const values = [
            data.pinNo, data.name, data.mobileNo,
            data.latitude, data.longitude, data.timestamp, data.attendanceMarked
        ];
        db.query(sql, values, (error) => {
            if (error) return res.status(500).json({ error });
            res.status(201).json({ message: 'Record added', id: data.pinNo });
        });
    });
});

// Update attendance record
app.put('/attendance/:pinNo', (req, res) => {
    const pinNo = req.params.pinNo;
    const data = req.body;
    const sql = 'UPDATE attendance SET name = ?, mobileNo = ?, latitude = ?, longitude = ?, timestamp = ?, attendanceMarked = ? WHERE pinNo = ?';
    const values = [
        data.name, data.mobileNo, data.latitude,
        data.longitude, data.timestamp, data.attendanceMarked, pinNo
    ];
    db.query(sql, values, (error, results) => {
        if (error) return res.status(500).json({ error });
        if (results.affectedRows === 0) return res.status(404).json({ message: 'Not found' });
        res.json({ message: 'Record updated' });
    });
});

// Delete attendance record
app.delete('/attendance/:pinNo', (req, res) => {
    const pinNo = req.params.pinNo;
    db.query('DELETE FROM attendance WHERE pinNo = ?', [pinNo], (error, results) => {
        if (error) return res.status(500).json({ error });
        if (results.affectedRows === 0) return res.status(404).json({ message: 'Not found' });
        res.json({ message: 'Record deleted' });
    });
});

// Start server
const PORT = 3000;
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
