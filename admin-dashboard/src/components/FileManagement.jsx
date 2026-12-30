import { useState, useEffect } from 'react';
import api from '../services/api';
import '../styles/file-management.css';

function FileManagement() {
  const [files, setFiles] = useState([]);
  const [selectedFiles, setSelectedFiles] = useState(new Set());
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [duplicateMode, setDuplicateMode] = useState('merge');
  const [uploadCount, setUploadCount] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    loadFiles();
  }, []);

  const loadFiles = async () => {
    try {
      setLoading(true);
      const response = await api.getBahanList();
      setFiles(response);
      setError('');
    } catch (err) {
      setError('Failed to load files: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  const uploadFiles = async (fileList) => {
    const uploadedFiles = Array.from(fileList);
    if (!uploadedFiles.length || uploading) return;

    const invalidFiles = uploadedFiles.filter(file =>
      !file.name.toLowerCase().endsWith('.txt'),
    );
    if (invalidFiles.length > 0) {
      setError(`Hanya file .txt yang diperbolehkan: ${invalidFiles.map(file => file.name).join(', ')}`);
      setSuccess('');
      return;
    }

    if (uploadedFiles.length > 100) {
      setError('Maksimal 100 file per unggahan.');
      setSuccess('');
      return;
    }

    const oversizedFiles = uploadedFiles.filter(file => file.size > 2 * 1024 * 1024);
    if (oversizedFiles.length > 0) {
      setError(`Ukuran file melebihi batas 2 MB: ${oversizedFiles.map(file => file.name).join(', ')}`);
      setSuccess('');
      return;
    }

    try {
      setUploading(true);
      setUploadCount(uploadedFiles.length);
      setError('');
      setSuccess('');

      const bahanArray = await Promise.all(
        uploadedFiles.map(async file => ({
          filename: file.name,
          content: await file.text(),
        })),
      );

      const response = await api.bulkUploadBahan(bahanArray, duplicateMode);
      const { inserted = 0, merged = 0, replaced = 0, skipped = 0 } = response.summary || {};
      setSuccess(
        `Selesai: ${inserted} baru, ${merged} digabung, ${replaced} diganti, ${skipped} dilewati.`,
      );
      
      await loadFiles();
    } catch (err) {
      setError('Upload failed: ' + err.message);
    } finally {
      setUploading(false);
      setUploadCount(0);
    }
  };

  const handleFileUpload = async (event) => {
    await uploadFiles(event.target.files);
    event.target.value = '';
  };

  const handleDrop = async (event) => {
    event.preventDefault();
    setIsDragging(false);
    await uploadFiles(event.dataTransfer.files);
  };

  const handleToggleSelect = (id) => {
    const newSelected = new Set(selectedFiles);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedFiles(newSelected);
  };

  const handleSelectAll = () => {
    if (selectedFiles.size === filteredFiles.length) {
      setSelectedFiles(new Set());
    } else {
      setSelectedFiles(new Set(filteredFiles.map(f => f.id)));
    }
  };

  const handleBulkDelete = async () => {
    if (!selectedFiles.size) {
      setError('Please select files to delete');
      return;
    }

    if (!window.confirm(`Delete ${selectedFiles.size} file(s)?`)) {
      return;
    }

    try {
      setError('');
      const ids = Array.from(selectedFiles);
      await api.bulkDeleteBahan(ids);
      setSuccess(`${ids.length} file(s) deleted successfully!`);
      setSelectedFiles(new Set());
      await loadFiles();
    } catch (err) {
      setError('Delete failed: ' + err.message);
    }
  };

  const filteredFiles = files.filter(file =>
    file.filename.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="file-management">
      <div className="management-container">
        {/* Upload Section */}
        <div className="upload-section">
          <h2>Upload Files</h2>
          <div className="duplicate-setting">
            <label htmlFor="duplicate-mode">Jika nama file sudah ada</label>
            <select
              id="duplicate-mode"
              value={duplicateMode}
              onChange={(event) => setDuplicateMode(event.target.value)}
              disabled={uploading}
            >
              <option value="merge">Gabungkan isi file</option>
              <option value="skip">Lewati file baru</option>
              <option value="replace">Ganti isi file lama</option>
            </select>
          </div>
          <div
            className={`upload-area${isDragging ? ' is-dragging' : ''}`}
            onDragEnter={(event) => {
              event.preventDefault();
              if (!uploading) setIsDragging(true);
            }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setIsDragging(false);
              }
            }}
            onDrop={handleDrop}
          >
            <label className="upload-label">
              <input
                type="file"
                multiple
                accept=".txt"
                onChange={handleFileUpload}
                disabled={uploading}
              />
              <div className="upload-content">
                <span className="upload-icon">📁</span>
                <p>Pilih atau jatuhkan banyak file TXT sekaligus</p>
                <small>Gunakan Ctrl+A atau Shift untuk memilih banyak file. Nama file dicocokkan tanpa membedakan huruf besar/kecil.</small>
              </div>
            </label>
            {uploading && (
              <div className="uploading">
                Mengunggah {uploadCount} file...
              </div>
            )}
          </div>
        </div>

        {/* Messages */}
        {error && <div className="alert alert-error">{error}</div>}
        {success && <div className="alert alert-success">{success}</div>}

        {/* File List Section */}
        <div className="file-list-section">
          <div className="list-header">
            <h2>Files ({filteredFiles.length})</h2>
            
            <div className="list-actions">
              <input
                type="text"
                placeholder="Search files..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="search-input"
              />
              
              {filteredFiles.length > 0 && (
                <>
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={selectedFiles.size === filteredFiles.length && filteredFiles.length > 0}
                      onChange={handleSelectAll}
                    />
                    Select All
                  </label>

                  {selectedFiles.size > 0 && (
                    <button
                      className="btn-delete-bulk"
                      onClick={handleBulkDelete}
                      disabled={loading}
                    >
                      Delete ({selectedFiles.size})
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {loading && <div className="loading">Loading files...</div>}
          
          {!loading && filteredFiles.length === 0 && (
            <div className="empty-state">
              <p>No files found. Upload some files to get started!</p>
            </div>
          )}

          {!loading && filteredFiles.length > 0 && (
            <div className="file-table">
              <div className="file-header">
                <div className="col-checkbox"></div>
                <div className="col-filename">Filename</div>
                <div className="col-date">Uploaded</div>
                <div className="col-size">Size</div>
              </div>
              
              {filteredFiles.map(file => (
                <div key={file.id} className="file-row">
                  <div className="col-checkbox">
                    <input
                      type="checkbox"
                      checked={selectedFiles.has(file.id)}
                      onChange={() => handleToggleSelect(file.id)}
                    />
                  </div>
                  <div className="col-filename">
                    <span className="file-icon">📄</span>
                    {file.filename}
                  </div>
                  <div className="col-date">
                    {new Date(file.upload_date).toLocaleDateString()}
                  </div>
                  <div className="col-size">-</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default FileManagement;
