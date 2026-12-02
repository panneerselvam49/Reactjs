import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import { uploadMetadataPath, uploadPath } from '../config/multer.ts';
import type { UploadedFileResponse, ApiResponse } from '../types/index.ts';

const getMetadataPath = (filename: string): string =>
	path.join(uploadMetadataPath, `${filename}.json`);

const saveUploadOwners = (files: Express.Multer.File[], userId: number): void => {
	const metadataPaths: string[] = [];

	try {
		for (const file of files) {
			const metadataPath = getMetadataPath(file.filename);
			fs.writeFileSync(metadataPath, JSON.stringify({ userId }), { flag: 'wx' });
			metadataPaths.push(metadataPath);
		}
	} catch (error) {
		for (const metadataPath of metadataPaths) {
			try {
				fs.unlinkSync(metadataPath);
			} catch (cleanupError) {
				console.error('Failed to clean up upload ownership metadata:', cleanupError);
			}
		}

		for (const file of files) {
			try {
				fs.unlinkSync(file.path);
			} catch (cleanupError) {
				console.error('Failed to clean up uploaded file:', cleanupError);
			}
		}

		throw error;
	}
};

const getBaseUrl = (req: Request): string => {
	return process.env.BASE_URL;
};

const mapFileToResponse = (req: Request, res: Response,file: Express.Multer.File): UploadedFileResponse => {
	const baseUrl = getBaseUrl(req);
	return {
		filename: file.filename,
		originalName: file.originalname,
		mimetype: file.mimetype,
		size: file.size,
		url: `${baseUrl}/uploads/${file.filename}`,
		uploadedAt: new Date().toISOString(),
		uploadedBy: res.locals.name
	};
};

export const uploadSingleFile = (
	req: Request,
	res: Response<ApiResponse<UploadedFileResponse>>
): void => {
	if (!req.file) {
		res.status(400).json({
			success: false,
			message: 'No file uploaded. Please supply a file under the field name "file".',
		});
		return;
	}

	try {
		saveUploadOwners([req.file], Number(res.locals.userId));
	} catch (err: unknown) {
		const error = err as Error;
		res.status(500).json({
			success: false,
			message: 'Failed to save file ownership',
			error: error.message,
		});
		return;
	}

	const fileData = mapFileToResponse(req, res,req.file);

	res.status(201).json({
		success: true,
		message: 'File uploaded successfully',
		data: fileData,
	});
};

export const uploadMultipleFiles = (
	req: Request,
	res: Response<ApiResponse<UploadedFileResponse[]>>
): void => {
	const files = req.files as Express.Multer.File[];

	if (!files || files.length === 0) {
		res.status(400).json({
			success: false,
			message: 'No files uploaded. Please supply files under the field name "files".',
		});
		return;
	}

	try {
		saveUploadOwners(files, Number(res.locals.userId));
	} catch (err: unknown) {
		const error = err as Error;
		res.status(500).json({
			success: false,
			message: 'Failed to save file ownership',
			error: error.message,
		});
		return;
	}

	let test = req.files;
	let orgFile = test?.map((file) => file.originalname);
	
	let duplicateFileName = new Set();

	for (let i=0; i<orgFile.length; i++) {
		if (duplicateFileName.has(orgFile[i])) {
			res.status(409).json({ success: false, message: "Duplicate file name please change it"});
			return;
		}
		duplicateFileName.add(orgFile[i]);
	}
	
	const filesData = files.map((file) => mapFileToResponse(req, res, file));

	res.status(201).json({
		success: true,
		message: `${files.length} file(s) uploaded successfully`,
		data: filesData,
	});
};

export const listUploadedFiles = (
	req: Request,
	res: Response<ApiResponse<UploadedFileResponse[]>>
): void => {
	try {
		if (!fs.existsSync(uploadPath)) {
			res.status(200).json({
				success: true,
				message: 'No files uploaded yet',
				data: [],
			});
			return;
		}

		const files = fs.readdirSync(uploadPath, { withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => entry.name);
		const baseUrl = getBaseUrl(req);

		const fileList: UploadedFileResponse[] = files.map((filename) => {
			const fullPath = path.join(uploadPath, filename);
			const stats = fs.statSync(fullPath);
			return {
				filename,
				originalName: filename,
				mimetype: 'application/octet-stream',
				size: stats.size,
				url: `${baseUrl}/uploads/${filename}`,
				uploadedAt: stats.birthtime.toISOString(),
			};
		});

		res.status(200).json({
			success: true,
			message: 'Files retrieved successfully',
			data: fileList,
		});
	} catch (err: unknown) {
		const error = err as Error;
		res.status(500).json({
			success: false,
			message: 'Failed to retrieve files',
			error: error.message,
		});
	}
};

export const deleteFile = (
	req: Request<{ filename: string }>,
	res: Response<ApiResponse>
): void => {
	const { filename } = req.params;

	const safeFilename = path.basename(filename);
	const filePath = path.join(uploadPath, safeFilename);
	const { role, userId } = res.locals;

	if (role !== 'admin' && role !== 'seller') {
		res.status(403).json({
			success: false,
			message: 'You do not have permission to delete files',
		});
		return;
	}

	if (!fs.existsSync(filePath)) {
		res.status(404).json({
			success: false,
			message: `File '${safeFilename}' not found`,
		});
		return;
	}

	const metadataPath = getMetadataPath(safeFilename);
	if (role === 'seller') {
		if (!fs.existsSync(metadataPath)) {
			res.status(403).json({
				success: false,
				message: 'You can only delete files that you uploaded',
			});
			return;
		}

		try {
			const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as { userId?: number };
			if (metadata.userId !== Number(userId)) {
				res.status(403).json({
					success: false,
					message: 'You can only delete files that you uploaded',
				});
				return;
			}
		} catch (err: unknown) {
			const error = err as Error;
			res.status(500).json({
				success: false,
				message: 'Failed to verify file ownership',
				error: error.message,
			});
			return;
		}
	}

	try {
		fs.unlinkSync(filePath);
		if (fs.existsSync(metadataPath)) {
			fs.unlinkSync(metadataPath);
		}
		res.status(200).json({
			success: true,
			message: `File '${safeFilename}' deleted successfully`,
		});
	} catch (err: unknown) {
		const error = err as Error;
		res.status(500).json({
			success: false,
			message: 'Failed to delete file',
			error: error.message,
		});
	}
};
